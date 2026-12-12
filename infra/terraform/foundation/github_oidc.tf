data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

locals {
  aws_account_id           = data.aws_caller_identity.current.account_id
  aws_region               = data.aws_region.current.region
  github_oidc_provider_arn = var.enable_github_oidc ? aws_iam_openid_connect_provider.github_actions[0].arn : null

  prod_dynamodb_table_arns = concat(
    [
      for t in var.prod_dynamodb_table_names :
      "arn:aws:dynamodb:*:${local.aws_account_id}:table/${t}"
    ],
    [
      "arn:aws:dynamodb:*:${local.aws_account_id}:table/${var.project_name}-production-*",
    ]
  )
}

# ==============================================================================
# GitHub Actions OIDC Provider
# ==============================================================================

resource "aws_iam_openid_connect_provider" "github_actions" {
  count = var.enable_github_oidc ? 1 : 0

  url            = "https://token.actions.githubusercontent.com"
  client_id_list = ["sts.amazonaws.com"]
}

# ==============================================================================
# Trust Policies (sub 조건을 environment / pull_request 단위로 엄격히 분리)
# ==============================================================================

data "aws_iam_policy_document" "github_actions_dev_deploy_trust" {
  count = var.enable_github_oidc ? 1 : 0

  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.github_oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repository}:environment:dev"]
    }
  }
}

data "aws_iam_policy_document" "github_actions_dev_diff_trust" {
  count = var.enable_github_oidc ? 1 : 0

  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.github_oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repository}:pull_request"]
    }
  }
}

data "aws_iam_policy_document" "github_actions_prod_deploy_trust" {
  count = var.enable_github_oidc ? 1 : 0

  statement {
    effect  = "Allow"
    actions = ["sts:AssumeRoleWithWebIdentity"]

    principals {
      type        = "Federated"
      identifiers = [local.github_oidc_provider_arn]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:aud"
      values   = ["sts.amazonaws.com"]
    }

    condition {
      test     = "StringEquals"
      variable = "token.actions.githubusercontent.com:sub"
      values   = ["repo:${var.github_repository}:environment:production"]
    }
  }
}

# ==============================================================================
# IAM Roles (3개: dev 배포, PR dev diff 읽기 전용, production 배포)
# ==============================================================================

resource "aws_iam_role" "github_actions_dev_deploy" {
  count = var.enable_github_oidc ? 1 : 0

  name                 = "github-actions-${var.project_name}-dev-deploy"
  description          = "GitHub Actions OIDC role for deploying ${var.project_name} dev stage via SST"
  assume_role_policy   = data.aws_iam_policy_document.github_actions_dev_deploy_trust[0].json
  max_session_duration = 3600
}

resource "aws_iam_role" "github_actions_dev_diff" {
  count = var.enable_github_oidc ? 1 : 0

  name                 = "github-actions-${var.project_name}-dev-diff"
  description          = "GitHub Actions OIDC read-only role for running SST diff against ${var.project_name} dev stage on PRs"
  assume_role_policy   = data.aws_iam_policy_document.github_actions_dev_diff_trust[0].json
  max_session_duration = 3600
}

resource "aws_iam_role" "github_actions_prod_deploy" {
  count = var.enable_github_oidc ? 1 : 0

  name                 = "github-actions-${var.project_name}-prod-deploy"
  description          = "GitHub Actions OIDC role for deploying ${var.project_name} production stage via SST"
  assume_role_policy   = data.aws_iam_policy_document.github_actions_prod_deploy_trust[0].json
  max_session_duration = 3600
}

# ==============================================================================
# 1. dev 배포 Role 권한 (dev 리소스 범위 제한 + production 명시적 거부)
# ==============================================================================

data "aws_iam_policy_document" "github_actions_dev_deploy" {
  statement {
    sid       = "AllowStsIdentity"
    effect    = "Allow"
    actions   = ["sts:GetCallerIdentity"]
    resources = ["*"]
  }

  statement {
    sid    = "AllowSstBootstrapBuckets"
    effect = "Allow"
    actions = [
      "s3:CreateBucket",
      "s3:ListBucket",
      "s3:GetBucketLocation",
      "s3:GetBucketVersioning",
      "s3:PutBucketVersioning",
      "s3:GetEncryptionConfiguration",
      "s3:PutEncryptionConfiguration",
      "s3:GetBucketPublicAccessBlock",
      "s3:PutBucketPublicAccessBlock",
      "s3:GetBucketTagging",
      "s3:PutBucketTagging",
      "s3:GetBucketPolicy",
    ]
    resources = [
      "arn:aws:s3:::sst-state-*",
      "arn:aws:s3:::sst-asset-*",
    ]
  }

  statement {
    sid    = "AllowSstDevStateAndAssets"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:GetObjectTagging",
      "s3:PutObjectTagging",
      "s3:DeleteObjectTagging",
      "s3:ListMultipartUploadParts",
      "s3:AbortMultipartUpload",
    ]
    resources = [
      "arn:aws:s3:::sst-asset-*/*",
      "arn:aws:s3:::sst-state-*/*/${var.project_name}/dev*",
    ]
  }

  statement {
    sid       = "AllowSstBootstrapMarkerRead"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::sst-state-*/bootstrap*"]
  }

  statement {
    sid    = "AllowSstDevSsm"
    effect = "Allow"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:PutParameter",
      "ssm:DeleteParameter",
      "ssm:AddTagsToResource",
      "ssm:ListTagsForResource",
    ]
    resources = [
      "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/sst/bootstrap",
      "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/sst/passphrase/${var.project_name}/dev",
      "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/sst/${var.project_name}/dev/*",
    ]
  }

  statement {
    sid    = "AllowDevLambdaFunctions"
    effect = "Allow"
    actions = [
      "lambda:CreateFunction",
      "lambda:DeleteFunction",
      "lambda:GetFunction*",
      "lambda:UpdateFunction*",
      "lambda:PublishVersion",
      "lambda:AddPermission",
      "lambda:RemovePermission",
      "lambda:GetPolicy",
      "lambda:PutFunctionConcurrency",
      "lambda:DeleteFunctionConcurrency",
      "lambda:TagResource",
      "lambda:UntagResource",
      "lambda:ListTags",
      "lambda:ListVersionsByFunction",
    ]
    resources = [
      "arn:aws:lambda:${local.aws_region}:${local.aws_account_id}:function:${var.project_name}-dev-*",
    ]
  }

  statement {
    sid    = "AllowDevLambdaLayers"
    effect = "Allow"
    actions = [
      "lambda:PublishLayerVersion",
      "lambda:DeleteLayerVersion",
      "lambda:GetLayerVersion",
      "lambda:ListLayerVersions",
    ]
    resources = [
      "arn:aws:lambda:${local.aws_region}:${local.aws_account_id}:layer:${var.project_name}-dev-*",
      "arn:aws:lambda:${local.aws_region}:${local.aws_account_id}:layer:${var.project_name}-dev-*:*",
    ]
  }

  statement {
    sid    = "AllowApiGatewayAndCognito"
    effect = "Allow"
    actions = [
      "apigateway:GET",
      "apigateway:POST",
      "apigateway:PUT",
      "apigateway:PATCH",
      "apigateway:DELETE",
      "apigateway:TagResource",
      "apigateway:UntagResource",
    ]
    resources = ["arn:aws:apigateway:${local.aws_region}::/*"]
  }

  statement {
    sid    = "AllowCognitoUserPools"
    effect = "Allow"
    actions = [
      "cognito-idp:CreateUserPool",
      "cognito-idp:UpdateUserPool",
      "cognito-idp:DeleteUserPool",
      "cognito-idp:DescribeUserPool",
      "cognito-idp:CreateUserPoolClient",
      "cognito-idp:UpdateUserPoolClient",
      "cognito-idp:DeleteUserPoolClient",
      "cognito-idp:DescribeUserPoolClient",
      "cognito-idp:GetUserPoolMfaConfig",
      "cognito-idp:SetUserPoolMfaConfig",
      "cognito-idp:TagResource",
      "cognito-idp:UntagResource",
      "cognito-idp:ListTagsForResource",
    ]
    resources = ["arn:aws:cognito-idp:${local.aws_region}:${local.aws_account_id}:userpool/*"]
  }

  statement {
    sid    = "AllowDevIamRoles"
    effect = "Allow"
    actions = [
      "iam:CreateRole",
      "iam:DeleteRole",
      "iam:GetRole",
      "iam:UpdateRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:PutRolePolicy",
      "iam:GetRolePolicy",
      "iam:DeleteRolePolicy",
      "iam:AttachRolePolicy",
      "iam:DetachRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:ListRoleTags",
    ]
    resources = ["arn:aws:iam::${local.aws_account_id}:role/${var.project_name}-dev-*"]
  }

  statement {
    sid       = "AllowPassDevExecutionRoles"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::${local.aws_account_id}:role/${var.project_name}-dev-*"]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com", "apigateway.amazonaws.com"]
    }
  }

  statement {
    sid    = "AllowDescribeLogsAndAlarms"
    effect = "Allow"
    actions = [
      "logs:DescribeLogGroups",
      "logs:CreateLogDelivery",
      "logs:GetLogDelivery",
      "logs:UpdateLogDelivery",
      "logs:DeleteLogDelivery",
      "logs:ListLogDeliveries",
      "logs:PutResourcePolicy",
      "logs:DescribeResourcePolicies",
      "cloudwatch:DescribeAlarms",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "AllowDevLogsCloudWatchSns"
    effect = "Allow"
    actions = [
      "logs:CreateLogGroup",
      "logs:DeleteLogGroup",
      "logs:PutRetentionPolicy",
      "logs:DeleteRetentionPolicy",
      "logs:TagResource",
      "logs:UntagResource",
      "logs:ListTagsForResource",
      "logs:ListTagsLogGroup",
      "cloudwatch:PutMetricAlarm",
      "cloudwatch:DeleteAlarms",
      "cloudwatch:TagResource",
      "cloudwatch:UntagResource",
      "cloudwatch:ListTagsForResource",
      "sns:CreateTopic",
      "sns:DeleteTopic",
      "sns:GetTopicAttributes",
      "sns:SetTopicAttributes",
      "sns:TagResource",
      "sns:UntagResource",
      "sns:ListTagsForResource",
      "sns:Subscribe",
      "sns:Unsubscribe",
    ]
    resources = [
      "arn:aws:logs:${local.aws_region}:${local.aws_account_id}:log-group:/aws/lambda/${var.project_name}-dev-*",
      "arn:aws:logs:${local.aws_region}:${local.aws_account_id}:log-group:/aws/apigateway/${var.project_name}-dev-*",
      "arn:aws:logs:${local.aws_region}:${local.aws_account_id}:log-group:/aws/vendedlogs/apis/${var.project_name}-dev-*",
      "arn:aws:cloudwatch:${local.aws_region}:${local.aws_account_id}:alarm:${var.project_name}-dev-*",
      "arn:aws:sns:${local.aws_region}:${local.aws_account_id}:${var.project_name}-dev-*",
    ]
  }

  statement {
    sid    = "AllowDevDataStoresControlPlane"
    effect = "Allow"
    actions = [
      "dynamodb:CreateTable",
      "dynamodb:DeleteTable",
      "dynamodb:DescribeTable",
      "dynamodb:DescribeContinuousBackups",
      "dynamodb:DescribeTimeToLive",
      "dynamodb:UpdateTable",
      "dynamodb:UpdateContinuousBackups",
      "dynamodb:UpdateTimeToLive",
      "dynamodb:TagResource",
      "dynamodb:UntagResource",
      "dynamodb:ListTagsOfResource",
      "s3:CreateBucket",
      "s3:DeleteBucket",
      "s3:ListBucket",
      "s3:GetBucket*",
      "s3:PutBucket*",
      "s3:GetEncryptionConfiguration",
      "s3:PutEncryptionConfiguration",
      "s3:GetLifecycleConfiguration",
      "s3:PutLifecycleConfiguration",
      "s3:PutBucketPublicAccessBlock",
      "s3:GetBucketPublicAccessBlock",
      "s3:PutBucketOwnershipControls",
      "s3:GetBucketOwnershipControls",
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
    ]
    resources = [
      "arn:aws:dynamodb:${local.aws_region}:${local.aws_account_id}:table/${var.project_name}-dev-*",
      "arn:aws:s3:::${var.project_name}-dev-*",
      "arn:aws:s3:::${var.project_name}-dev-*/*",
    ]
  }

  # 심층 방어: production 및 계정 관리/OIDC 리소스 명시적 거부
  statement {
    sid     = "DenyProdAndAdminIam"
    effect  = "Deny"
    actions = ["iam:*"]
    resources = [
      "arn:aws:iam::${local.aws_account_id}:role/${var.project_name}-production-*",
      "arn:aws:iam::${local.aws_account_id}:role/github-actions-*",
      "arn:aws:iam::${local.aws_account_id}:role/OrganizationAccountAccessRole",
      "arn:aws:iam::${local.aws_account_id}:oidc-provider/*",
    ]
  }

  statement {
    sid       = "DenyProdDynamoDb"
    effect    = "Deny"
    actions   = ["dynamodb:*"]
    resources = local.prod_dynamodb_table_arns
  }

  statement {
    sid     = "DenyProdS3AndState"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      "arn:aws:s3:::${var.project_name}-production-*",
      "arn:aws:s3:::${var.project_name}-production-*/*",
      "arn:aws:s3:::${var.prod_gpx_bucket_prefix}-*",
      "arn:aws:s3:::${var.prod_gpx_bucket_prefix}-*/*",
      "arn:aws:s3:::ku-smartwalkingtour-seoultrail-gpxstorage-bucket",
      "arn:aws:s3:::ku-smartwalkingtour-seoultrail-gpxstorage-bucket/*",
      "arn:aws:s3:::sst-state-*/*/${var.project_name}/production*",
    ]
  }

  statement {
    sid     = "DenyProdComputeAndSsm"
    effect  = "Deny"
    actions = ["lambda:*", "ssm:*"]
    resources = [
      "arn:aws:lambda:*:${local.aws_account_id}:function:${var.project_name}-production-*",
      "arn:aws:ssm:*:${local.aws_account_id}:parameter/sst/${var.project_name}/production/*",
      "arn:aws:ssm:*:${local.aws_account_id}:parameter/sst/passphrase/${var.project_name}/production",
    ]
  }
}

resource "aws_iam_role_policy" "github_actions_dev_deploy" {
  count = var.enable_github_oidc ? 1 : 0

  name   = "github-actions-${var.project_name}-dev-deploy-policy"
  role   = aws_iam_role.github_actions_dev_deploy[0].id
  policy = data.aws_iam_policy_document.github_actions_dev_deploy.json
}

# ==============================================================================
# 2. PR dev diff Role 권한 (제어 영역·SST 상태 읽기 전용, 쓰기·데이터 읽기 없음)
# ==============================================================================

data "aws_iam_policy_document" "github_actions_dev_diff" {
  statement {
    sid       = "AllowStsIdentity"
    effect    = "Allow"
    actions   = ["sts:GetCallerIdentity"]
    resources = ["*"]
  }

  statement {
    sid    = "AllowSstBootstrapMetaReadOnly"
    effect = "Allow"
    actions = [
      "s3:ListBucket",
      "s3:GetBucketLocation",
      "s3:GetBucketVersioning",
      "s3:GetBucketTagging",
    ]
    resources = [
      "arn:aws:s3:::sst-state-*",
      "arn:aws:s3:::sst-asset-*",
    ]
  }

  statement {
    sid     = "AllowSstDevStateReadOnly"
    effect  = "Allow"
    actions = ["s3:GetObject", "s3:GetObjectTagging"]
    resources = [
      "arn:aws:s3:::sst-state-*/*/${var.project_name}/dev*",
      "arn:aws:s3:::sst-state-*/bootstrap*",
    ]
  }

  statement {
    sid       = "AllowSstAssetTaggingReadOnly"
    effect    = "Allow"
    actions   = ["s3:GetObjectTagging"]
    resources = ["arn:aws:s3:::sst-asset-*/*"]
  }

  statement {
    sid    = "AllowSstDevSsmReadOnly"
    effect = "Allow"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
    ]
    resources = [
      "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/sst/bootstrap",
      "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/sst/passphrase/${var.project_name}/dev",
      "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/sst/${var.project_name}/dev/*",
    ]
  }

  statement {
    sid    = "AllowDevControlPlaneMetadataReadOnly"
    effect = "Allow"
    actions = [
      "lambda:GetFunction",
      "lambda:GetFunctionConfiguration",
      "lambda:GetFunctionCodeSigningConfig",
      "lambda:GetPolicy",
      "lambda:ListVersionsByFunction",
      "lambda:ListTags",
      "lambda:GetLayerVersion",
      "lambda:ListLayerVersions",
      "apigateway:GET",
      "cognito-idp:DescribeUserPool",
      "cognito-idp:DescribeUserPoolClient",
      "cognito-idp:GetUserPoolMfaConfig",
      "cognito-idp:ListTagsForResource",
      "iam:GetRole",
      "iam:GetRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListRoleTags",
      "logs:DescribeLogGroups",
      "logs:ListTagsForResource",
      "logs:ListTagsLogGroup",
      "cloudwatch:DescribeAlarms",
      "cloudwatch:ListTagsForResource",
      "sns:GetTopicAttributes",
      "sns:ListTagsForResource",
      "dynamodb:DescribeTable",
      "dynamodb:DescribeContinuousBackups",
      "dynamodb:DescribeTimeToLive",
      "dynamodb:ListTagsOfResource",
      "s3:ListBucket",
      "s3:GetBucketLocation",
      "s3:GetBucketVersioning",
      "s3:GetEncryptionConfiguration",
      "s3:GetBucketPublicAccessBlock",
      "s3:GetBucketOwnershipControls",
      "s3:GetLifecycleConfiguration",
      "s3:GetBucketTagging",
      "acm:DescribeCertificate",
      "acm:ListCertificates",
      "acm:ListTagsForCertificate",
      "route53:GetHostedZone",
      "route53:ListHostedZones*",
      "route53:ListResourceRecordSets",
    ]
    resources = [
      "arn:aws:lambda:${local.aws_region}:${local.aws_account_id}:function:${var.project_name}-dev-*",
      "arn:aws:lambda:${local.aws_region}:${local.aws_account_id}:layer:${var.project_name}-dev-*",
      "arn:aws:lambda:${local.aws_region}:${local.aws_account_id}:layer:${var.project_name}-dev-*:*",
      "arn:aws:apigateway:${local.aws_region}::/*",
      "arn:aws:cognito-idp:${local.aws_region}:${local.aws_account_id}:userpool/*",
      "arn:aws:iam::${local.aws_account_id}:role/${var.project_name}-dev-*",
      "arn:aws:sns:${local.aws_region}:${local.aws_account_id}:${var.project_name}-dev-*",
      "arn:aws:dynamodb:${local.aws_region}:${local.aws_account_id}:table/${var.project_name}-dev-*",
      "arn:aws:s3:::${var.project_name}-dev-*",
      "*",
    ]
  }

  # 심층 방어: 데이터 영역 읽기·로그 조회·production 상태 접근 명시적 거부
  statement {
    sid    = "DenyDataPlaneAndLogsReads"
    effect = "Deny"
    actions = [
      "dynamodb:GetItem",
      "dynamodb:BatchGetItem",
      "dynamodb:Query",
      "dynamodb:Scan",
      "dynamodb:PartiQLSelect",
      "dynamodb:ExecuteStatement",
      "dynamodb:BatchExecuteStatement",
      "cognito-idp:ListUsers",
      "cognito-idp:AdminGetUser",
      "cognito-idp:AdminList*",
      "logs:GetLogEvents",
      "logs:FilterLogEvents",
      "logs:StartQuery",
      "logs:GetQueryResults",
    ]
    resources = ["*"]
  }

  statement {
    sid     = "DenyProdStateAndDataBuckets"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      "arn:aws:s3:::${var.project_name}-production-*",
      "arn:aws:s3:::${var.project_name}-production-*/*",
      "arn:aws:s3:::${var.prod_gpx_bucket_prefix}-*",
      "arn:aws:s3:::${var.prod_gpx_bucket_prefix}-*/*",
      "arn:aws:s3:::ku-smartwalkingtour-seoultrail-gpxstorage-bucket",
      "arn:aws:s3:::ku-smartwalkingtour-seoultrail-gpxstorage-bucket/*",
      "arn:aws:s3:::sst-state-*/*/${var.project_name}/production*",
    ]
  }
}

resource "aws_iam_role_policy" "github_actions_dev_diff" {
  count = var.enable_github_oidc ? 1 : 0

  name   = "github-actions-${var.project_name}-dev-diff-policy"
  role   = aws_iam_role.github_actions_dev_diff[0].id
  policy = data.aws_iam_policy_document.github_actions_dev_diff.json
}

# ==============================================================================
# 3. production 배포 Role 권한 (production 리소스 범위 + dev/OIDC/데이터 삭제 차단)
# ==============================================================================

data "aws_iam_policy_document" "github_actions_prod_deploy" {
  statement {
    sid       = "AllowStsIdentity"
    effect    = "Allow"
    actions   = ["sts:GetCallerIdentity"]
    resources = ["*"]
  }

  statement {
    sid    = "AllowSstBootstrapBuckets"
    effect = "Allow"
    actions = [
      "s3:CreateBucket",
      "s3:ListBucket",
      "s3:GetBucketLocation",
      "s3:GetBucketVersioning",
      "s3:PutBucketVersioning",
      "s3:GetEncryptionConfiguration",
      "s3:PutEncryptionConfiguration",
      "s3:GetBucketPublicAccessBlock",
      "s3:PutBucketPublicAccessBlock",
      "s3:GetBucketTagging",
      "s3:PutBucketTagging",
      "s3:GetBucketPolicy",
    ]
    resources = [
      "arn:aws:s3:::sst-state-*",
      "arn:aws:s3:::sst-asset-*",
    ]
  }

  statement {
    sid    = "AllowSstProdStateAndAssets"
    effect = "Allow"
    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject",
      "s3:GetObjectTagging",
      "s3:PutObjectTagging",
      "s3:DeleteObjectTagging",
      "s3:ListMultipartUploadParts",
      "s3:AbortMultipartUpload",
    ]
    resources = [
      "arn:aws:s3:::sst-asset-*/*",
      "arn:aws:s3:::sst-state-*/*/${var.project_name}/production*",
    ]
  }

  statement {
    sid       = "AllowSstBootstrapMarkerRead"
    effect    = "Allow"
    actions   = ["s3:GetObject"]
    resources = ["arn:aws:s3:::sst-state-*/bootstrap*"]
  }

  statement {
    sid    = "AllowSstProdSsm"
    effect = "Allow"
    actions = [
      "ssm:GetParameter",
      "ssm:GetParameters",
      "ssm:GetParametersByPath",
      "ssm:PutParameter",
      "ssm:DeleteParameter",
      "ssm:AddTagsToResource",
      "ssm:ListTagsForResource",
    ]
    resources = [
      "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/sst/bootstrap",
      "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/sst/passphrase/${var.project_name}/production",
      "arn:aws:ssm:${local.aws_region}:${local.aws_account_id}:parameter/sst/${var.project_name}/production/*",
    ]
  }

  statement {
    sid    = "AllowProdLambdaFunctions"
    effect = "Allow"
    actions = [
      "lambda:CreateFunction",
      "lambda:DeleteFunction",
      "lambda:GetFunction*",
      "lambda:UpdateFunction*",
      "lambda:PublishVersion",
      "lambda:AddPermission",
      "lambda:RemovePermission",
      "lambda:GetPolicy",
      "lambda:PutFunctionConcurrency",
      "lambda:DeleteFunctionConcurrency",
      "lambda:TagResource",
      "lambda:UntagResource",
      "lambda:ListTags",
      "lambda:ListVersionsByFunction",
    ]
    resources = [
      "arn:aws:lambda:${local.aws_region}:${local.aws_account_id}:function:${var.project_name}-production-*",
    ]
  }

  statement {
    sid    = "AllowProdLambdaLayers"
    effect = "Allow"
    actions = [
      "lambda:PublishLayerVersion",
      "lambda:DeleteLayerVersion",
      "lambda:GetLayerVersion",
      "lambda:ListLayerVersions",
    ]
    resources = [
      "arn:aws:lambda:${local.aws_region}:${local.aws_account_id}:layer:${var.project_name}-production-*",
      "arn:aws:lambda:${local.aws_region}:${local.aws_account_id}:layer:${var.project_name}-production-*:*",
    ]
  }

  statement {
    sid    = "AllowApiGatewayAndCognito"
    effect = "Allow"
    actions = [
      "apigateway:GET",
      "apigateway:POST",
      "apigateway:PUT",
      "apigateway:PATCH",
      "apigateway:DELETE",
      "apigateway:TagResource",
      "apigateway:UntagResource",
    ]
    resources = ["arn:aws:apigateway:${local.aws_region}::/*"]
  }

  statement {
    sid    = "AllowCognitoUserPools"
    effect = "Allow"
    actions = [
      "cognito-idp:CreateUserPool",
      "cognito-idp:UpdateUserPool",
      "cognito-idp:DeleteUserPool",
      "cognito-idp:DescribeUserPool",
      "cognito-idp:CreateUserPoolClient",
      "cognito-idp:UpdateUserPoolClient",
      "cognito-idp:DeleteUserPoolClient",
      "cognito-idp:DescribeUserPoolClient",
      "cognito-idp:GetUserPoolMfaConfig",
      "cognito-idp:SetUserPoolMfaConfig",
      "cognito-idp:TagResource",
      "cognito-idp:UntagResource",
      "cognito-idp:ListTagsForResource",
    ]
    resources = ["arn:aws:cognito-idp:${local.aws_region}:${local.aws_account_id}:userpool/*"]
  }

  statement {
    sid    = "AllowProdIamRoles"
    effect = "Allow"
    actions = [
      "iam:CreateRole",
      "iam:DeleteRole",
      "iam:GetRole",
      "iam:UpdateRole",
      "iam:UpdateAssumeRolePolicy",
      "iam:PutRolePolicy",
      "iam:GetRolePolicy",
      "iam:DeleteRolePolicy",
      "iam:AttachRolePolicy",
      "iam:DetachRolePolicy",
      "iam:ListRolePolicies",
      "iam:ListAttachedRolePolicies",
      "iam:ListInstanceProfilesForRole",
      "iam:TagRole",
      "iam:UntagRole",
      "iam:ListRoleTags",
    ]
    resources = ["arn:aws:iam::${local.aws_account_id}:role/${var.project_name}-production-*"]
  }

  statement {
    sid       = "AllowPassProdExecutionRoles"
    effect    = "Allow"
    actions   = ["iam:PassRole"]
    resources = ["arn:aws:iam::${local.aws_account_id}:role/${var.project_name}-production-*"]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com", "apigateway.amazonaws.com"]
    }
  }

  statement {
    sid    = "AllowDescribeLogsAlarmsAndDomains"
    effect = "Allow"
    actions = [
      "logs:DescribeLogGroups",
      "logs:CreateLogDelivery",
      "logs:GetLogDelivery",
      "logs:UpdateLogDelivery",
      "logs:DeleteLogDelivery",
      "logs:ListLogDeliveries",
      "logs:PutResourcePolicy",
      "logs:DescribeResourcePolicies",
      "cloudwatch:DescribeAlarms",
      "acm:DescribeCertificate",
      "acm:ListCertificates",
      "acm:ListTagsForCertificate",
      "route53:GetHostedZone",
      "route53:ListHostedZones*",
      "route53:ListResourceRecordSets",
      "route53:ChangeResourceRecordSets",
      "route53:GetChange",
    ]
    resources = ["*"]
  }

  statement {
    sid    = "AllowProdLogsCloudWatchSns"
    effect = "Allow"
    actions = [
      "logs:CreateLogGroup",
      "logs:DeleteLogGroup",
      "logs:PutRetentionPolicy",
      "logs:DeleteRetentionPolicy",
      "logs:TagResource",
      "logs:UntagResource",
      "logs:ListTagsForResource",
      "logs:ListTagsLogGroup",
      "cloudwatch:PutMetricAlarm",
      "cloudwatch:DeleteAlarms",
      "cloudwatch:TagResource",
      "cloudwatch:UntagResource",
      "cloudwatch:ListTagsForResource",
      "sns:CreateTopic",
      "sns:DeleteTopic",
      "sns:GetTopicAttributes",
      "sns:SetTopicAttributes",
      "sns:TagResource",
      "sns:UntagResource",
      "sns:ListTagsForResource",
      "sns:Subscribe",
      "sns:Unsubscribe",
    ]
    resources = [
      "arn:aws:logs:${local.aws_region}:${local.aws_account_id}:log-group:/aws/lambda/${var.project_name}-production-*",
      "arn:aws:logs:${local.aws_region}:${local.aws_account_id}:log-group:/aws/apigateway/${var.project_name}-production-*",
      "arn:aws:logs:${local.aws_region}:${local.aws_account_id}:log-group:/aws/vendedlogs/apis/${var.project_name}-production-*",
      "arn:aws:cloudwatch:${local.aws_region}:${local.aws_account_id}:alarm:${var.project_name}-*",
      "arn:aws:sns:${local.aws_region}:${local.aws_account_id}:${var.project_name}-production-*",
    ]
  }

  statement {
    sid    = "AllowProdDynamoDbMetadataReadOnly"
    effect = "Allow"
    actions = [
      "dynamodb:DescribeTable",
      "dynamodb:DescribeContinuousBackups",
      "dynamodb:DescribeTimeToLive",
      "dynamodb:ListTagsOfResource",
    ]
    resources = local.prod_dynamodb_table_arns
  }

  statement {
    sid    = "AllowProdSstManagedDynamoDb"
    effect = "Allow"
    actions = [
      "dynamodb:CreateTable",
      "dynamodb:DescribeTable",
      "dynamodb:DescribeContinuousBackups",
      "dynamodb:DescribeTimeToLive",
      "dynamodb:UpdateTable",
      "dynamodb:UpdateContinuousBackups",
      "dynamodb:UpdateTimeToLive",
      "dynamodb:TagResource",
      "dynamodb:UntagResource",
      "dynamodb:ListTagsOfResource",
    ]
    resources = [
      "arn:aws:dynamodb:${local.aws_region}:${local.aws_account_id}:table/${var.project_name}-production-*",
    ]
  }

  # 심층 방어: dev·OIDC·계정 관리 Role 및 운영 데이터 삭제 차단
  statement {
    sid     = "DenyAdminAndDevIam"
    effect  = "Deny"
    actions = ["iam:*"]
    resources = [
      "arn:aws:iam::${local.aws_account_id}:role/${var.project_name}-dev-*",
      "arn:aws:iam::${local.aws_account_id}:role/github-actions-*",
      "arn:aws:iam::${local.aws_account_id}:role/OrganizationAccountAccessRole",
      "arn:aws:iam::${local.aws_account_id}:oidc-provider/*",
    ]
  }

  statement {
    sid       = "DenyProdDynamoDbTableDelete"
    effect    = "Deny"
    actions   = ["dynamodb:DeleteTable"]
    resources = local.prod_dynamodb_table_arns
  }

  statement {
    sid    = "DenyProdGpxBucketDestruction"
    effect = "Deny"
    actions = [
      "s3:DeleteBucket",
      "s3:DeleteObject*",
    ]
    resources = [
      "arn:aws:s3:::${var.prod_gpx_bucket_prefix}-*",
      "arn:aws:s3:::${var.prod_gpx_bucket_prefix}-*/*",
    ]
  }

  statement {
    sid     = "DenyDevStateAccess"
    effect  = "Deny"
    actions = ["s3:*"]
    resources = [
      "arn:aws:s3:::sst-state-*/*/${var.project_name}/dev*",
    ]
  }
}

resource "aws_iam_role_policy" "github_actions_prod_deploy" {
  count = var.enable_github_oidc ? 1 : 0

  name   = "github-actions-${var.project_name}-prod-deploy-policy"
  role   = aws_iam_role.github_actions_prod_deploy[0].id
  policy = data.aws_iam_policy_document.github_actions_prod_deploy.json
}
