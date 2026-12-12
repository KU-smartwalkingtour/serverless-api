# IAM Identity Center 인스턴스 조회 (1차 apply 후 수동 활성화한 뒤 enable_sso = true로 적용)
data "aws_ssoadmin_instances" "this" {
  count = var.enable_sso ? 1 : 0
}

locals {
  sso_instance_arn      = var.enable_sso ? tolist(data.aws_ssoadmin_instances.this[0].arns)[0] : null
  sso_identity_store_id = var.enable_sso ? tolist(data.aws_ssoadmin_instances.this[0].identity_store_ids)[0] : null
  prod_admin_users      = { for k, v in var.sso_users : k => v if v.is_prod_admin }
}

# ==============================================================================
# Groups & Users (Identity Store)
# ==============================================================================

resource "aws_identitystore_group" "developers" {
  count = var.enable_sso ? 1 : 0

  identity_store_id = local.sso_identity_store_id
  display_name      = "${var.project_name}-developers"
  description       = "ku-swt 개발자 전원 (dev 개발·배포 및 선택적 prod 조회)"
}

resource "aws_identitystore_group" "prod_admins" {
  count = var.enable_sso ? 1 : 0

  identity_store_id = local.sso_identity_store_id
  display_name      = "${var.project_name}-prod-admins"
  description       = "ku-swt 멤버 계정 prod 인프라 통제 담당자"
}

resource "aws_identitystore_user" "members" {
  for_each = var.enable_sso ? var.sso_users : {}

  identity_store_id = local.sso_identity_store_id
  user_name         = each.key
  display_name      = each.value.display_name

  name {
    given_name  = each.value.given_name
    family_name = each.value.family_name
  }

  emails {
    value   = each.value.email
    primary = true
  }
}

resource "aws_identitystore_group_membership" "developers" {
  for_each = var.enable_sso ? var.sso_users : {}

  identity_store_id = local.sso_identity_store_id
  group_id          = aws_identitystore_group.developers[0].group_id
  member_id         = aws_identitystore_user.members[each.key].user_id
}

resource "aws_identitystore_group_membership" "prod_admins" {
  for_each = var.enable_sso ? local.prod_admin_users : {}

  identity_store_id = local.sso_identity_store_id
  group_id          = aws_identitystore_group.prod_admins[0].group_id
  member_id         = aws_identitystore_user.members[each.key].user_id
}

# ==============================================================================
# Permission Sets
# ==============================================================================

# 1. ProdInfraAdmin: ku-swt 멤버 계정 인프라 통제권 (세션 2시간, SCP 경계 내 동작)
resource "aws_ssoadmin_permission_set" "prod_infra_admin" {
  count = var.enable_sso ? 1 : 0

  name             = "ProdInfraAdmin"
  description      = "Admin access for ku-swt member account infrastructure and break-glass recovery (2h session)"
  instance_arn     = local.sso_instance_arn
  session_duration = "PT2H"
}

resource "aws_ssoadmin_managed_policy_attachment" "prod_infra_admin" {
  count = var.enable_sso ? 1 : 0

  instance_arn       = local.sso_instance_arn
  permission_set_arn = aws_ssoadmin_permission_set.prod_infra_admin[0].arn
  managed_policy_arn = "arn:aws:iam::aws:policy/AdministratorAccess"
}

# 2. ProdReadOnly: 운영 로그·메트릭·설정 조회 전용
resource "aws_ssoadmin_permission_set" "prod_read_only" {
  count = var.enable_sso ? 1 : 0

  name             = "ProdReadOnly"
  description      = "Read-only access for ku-swt member account logs, metrics, and configuration"
  instance_arn     = local.sso_instance_arn
  session_duration = "PT4H"
}

resource "aws_ssoadmin_managed_policy_attachment" "prod_read_only" {
  count = var.enable_sso ? 1 : 0

  instance_arn       = local.sso_instance_arn
  permission_set_arn = aws_ssoadmin_permission_set.prod_read_only[0].arn
  managed_policy_arn = "arn:aws:iam::aws:policy/ReadOnlyAccess"
}

# 3. DevDeveloper: dev/개인 stage SST 개발·배포 허용 + 운영 핵심 리소스 수정 차단
resource "aws_ssoadmin_permission_set" "dev_developer" {
  count = var.enable_sso ? 1 : 0

  name             = "DevDeveloper"
  description      = "Developer access for ku-swt dev/personal stages with production resource write protection"
  instance_arn     = local.sso_instance_arn
  session_duration = "PT8H"
}

resource "aws_ssoadmin_managed_policy_attachment" "dev_developer_power_user" {
  count = var.enable_sso ? 1 : 0

  instance_arn       = local.sso_instance_arn
  permission_set_arn = aws_ssoadmin_permission_set.dev_developer[0].arn
  managed_policy_arn = "arn:aws:iam::aws:policy/PowerUserAccess"
}

data "aws_iam_policy_document" "dev_developer_inline" {
  # SST Lambda 실행 Role 생성·관리에 필요한 IAM 권한 (ku-swt-* 역할 한정)
  statement {
    sid    = "AllowSstDevIamRoles"
    effect = "Allow"

    actions = [
      "iam:CreateRole",
      "iam:DeleteRole",
      "iam:GetRole",
      "iam:UpdateRole",
      "iam:PassRole",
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
    ]

    resources = [
      "arn:aws:iam::${aws_organizations_account.ku_swt.id}:role/${var.project_name}-*",
    ]
  }

  # 운영 stage Role, OIDC, 계정 관리 Role 변경 차단
  statement {
    sid    = "DenyProdAndAdminIamChanges"
    effect = "Deny"

    actions = [
      "iam:*",
    ]

    resources = [
      "arn:aws:iam::${aws_organizations_account.ku_swt.id}:role/${var.project_name}-production-*",
      "arn:aws:iam::${aws_organizations_account.ku_swt.id}:role/OrganizationAccountAccessRole",
      "arn:aws:iam::${aws_organizations_account.ku_swt.id}:role/github-actions-*",
      "arn:aws:iam::${aws_organizations_account.ku_swt.id}:oidc-provider/*",
    ]
  }

  # 운영 DynamoDB 테이블 쓰기·삭제 차단
  statement {
    sid    = "DenyProdDynamoDbWrites"
    effect = "Deny"

    actions = [
      "dynamodb:PutItem",
      "dynamodb:UpdateItem",
      "dynamodb:DeleteItem",
      "dynamodb:BatchWriteItem",
      "dynamodb:DeleteTable",
      "dynamodb:UpdateTable",
      "dynamodb:RestoreTable*",
    ]

    resources = concat(
      [
        for t in var.prod_dynamodb_table_names :
        "arn:aws:dynamodb:*:${aws_organizations_account.ku_swt.id}:table/${t}"
      ],
      [
        "arn:aws:dynamodb:*:${aws_organizations_account.ku_swt.id}:table/${var.project_name}-production-*",
      ]
    )
  }

  # 운영 GPX S3 버킷 쓰기·삭제 차단
  statement {
    sid    = "DenyProdS3Writes"
    effect = "Deny"

    actions = [
      "s3:Put*",
      "s3:Delete*",
      "s3:AbortMultipartUpload",
    ]

    resources = [
      "arn:aws:s3:::${var.prod_gpx_bucket_name}",
      "arn:aws:s3:::${var.prod_gpx_bucket_name}/*",
      "arn:aws:s3:::${var.project_name}-production-*",
      "arn:aws:s3:::${var.project_name}-production-*/*",
    ]
  }

  # SST bootstrap 상태 버킷의 production 상태·잠금 경로 접근 차단
  statement {
    sid    = "DenyProdSstStateAccess"
    effect = "Deny"

    actions = [
      "s3:GetObject*",
      "s3:PutObject*",
      "s3:DeleteObject*",
    ]

    resources = [
      "arn:aws:s3:::sst-state-*/app/${var.project_name}/production*",
      "arn:aws:s3:::sst-state-*/lock/${var.project_name}/production*",
    ]
  }

  # production stage Lambda 및 SSM 파라미터 변경 차단
  statement {
    sid    = "DenyProdComputeAndSsmWrites"
    effect = "Deny"

    actions = [
      "lambda:Update*",
      "lambda:Delete*",
      "lambda:Put*",
      "lambda:Publish*",
      "ssm:PutParameter",
      "ssm:DeleteParameter*",
    ]

    resources = [
      "arn:aws:lambda:*:${aws_organizations_account.ku_swt.id}:function:${var.project_name}-production-*",
      "arn:aws:ssm:*:${aws_organizations_account.ku_swt.id}:parameter/sst/${var.project_name}/production/*",
    ]
  }
}

resource "aws_ssoadmin_permission_set_inline_policy" "dev_developer" {
  count = var.enable_sso ? 1 : 0

  instance_arn       = local.sso_instance_arn
  permission_set_arn = aws_ssoadmin_permission_set.dev_developer[0].arn
  inline_policy      = data.aws_iam_policy_document.dev_developer_inline.json
}

# ==============================================================================
# Account Assignments (ku-swt 멤버 계정에만 할당, Management 계정 미할당)
# ==============================================================================

resource "aws_ssoadmin_account_assignment" "prod_admins_to_ku_swt" {
  count = var.enable_sso ? 1 : 0

  instance_arn       = local.sso_instance_arn
  permission_set_arn = aws_ssoadmin_permission_set.prod_infra_admin[0].arn

  principal_id   = aws_identitystore_group.prod_admins[0].group_id
  principal_type = "GROUP"

  target_id   = aws_organizations_account.ku_swt.id
  target_type = "AWS_ACCOUNT"
}

resource "aws_ssoadmin_account_assignment" "developers_dev_to_ku_swt" {
  count = var.enable_sso ? 1 : 0

  instance_arn       = local.sso_instance_arn
  permission_set_arn = aws_ssoadmin_permission_set.dev_developer[0].arn

  principal_id   = aws_identitystore_group.developers[0].group_id
  principal_type = "GROUP"

  target_id   = aws_organizations_account.ku_swt.id
  target_type = "AWS_ACCOUNT"
}

resource "aws_ssoadmin_account_assignment" "developers_readonly_to_ku_swt" {
  count = var.enable_sso && var.assign_prod_readonly_to_developers ? 1 : 0

  instance_arn       = local.sso_instance_arn
  permission_set_arn = aws_ssoadmin_permission_set.prod_read_only[0].arn

  principal_id   = aws_identitystore_group.developers[0].group_id
  principal_type = "GROUP"

  target_id   = aws_organizations_account.ku_swt.id
  target_type = "AWS_ACCOUNT"
}
