# AWS Organization (기존 계정을 Management 계정으로 승격)
resource "aws_organizations_organization" "this" {
  feature_set = "ALL"

  aws_service_access_principals = [
    "sso.amazonaws.com",
  ]

  enabled_policy_types = [
    "SERVICE_CONTROL_POLICY",
  ]
}

# ku-swt 전용 멤버 계정 (우선 dev·prod 공존, 추후 dev만 별도 멤버 계정으로 분리)
resource "aws_organizations_account" "ku_swt" {
  name                       = var.member_account_name
  email                      = var.member_account_email
  role_name                  = "OrganizationAccountAccessRole"
  iam_user_access_to_billing = "ALLOW"
  close_on_deletion          = false

  depends_on = [aws_organizations_organization.this]

  lifecycle {
    ignore_changes = [
      role_name,
      iam_user_access_to_billing,
    ]
  }
}

# ku-swt 멤버 계정 가드레일 SCP: 비인가 리전 및 고비용 서비스 차단
data "aws_iam_policy_document" "ku_swt_guardrails_scp" {
  statement {
    sid    = "DenyUnsupportedRegions"
    effect = "Deny"

    # 글로벌 서비스는 리전 조건 평가에서 제외
    not_actions = [
      "budgets:*",
      "ce:*",
      "cloudfront:*",
      "globalaccelerator:*",
      "iam:*",
      "organizations:*",
      "route53:*",
      "route53domains:*",
      "s3:GetAccountPublicAccessBlock",
      "s3:ListAllMyBuckets",
      "s3:PutAccountPublicAccessBlock",
      "shield:*",
      "signin:*",
      "sso:*",
      "sts:*",
      "support:*",
      "trustedadvisor:*",
      "waf:*",
      "waf-regional:*",
      "wafv2:*",
    ]

    resources = ["*"]

    condition {
      test     = "StringNotEquals"
      variable = "aws:RequestedRegion"
      values   = var.allowed_regions
    }
  }

  statement {
    sid    = "DenyHighCostServices"
    effect = "Deny"

    actions = [
      "ec2:RunInstances",
      "ec2:CreateNatGateway",
      "ec2:AllocateAddress",
      "rds:*",
      "eks:*",
      "ecs:*",
      "es:*",
      "aoss:*",
      "redshift:*",
      "redshift-serverless:*",
      "sagemaker:*",
      "emr:*",
      "elasticache:*",
      "dax:*",
      "neptune-db:*",
      "docdb:*",
      "msk:*",
      "kafka:*",
      "bedrock:*",
      "fsx:*",
      "efs:*",
    ]

    resources = ["*"]
  }

  statement {
    sid       = "DenyLeaveOrganization"
    effect    = "Deny"
    actions   = ["organizations:LeaveOrganization"]
    resources = ["*"]
  }
}

resource "aws_organizations_policy" "ku_swt_guardrails" {
  name        = "${var.project_name}-member-guardrails"
  description = "ku-swt 멤버 계정용 리전 제한 및 고비용 서비스 차단 SCP"
  type        = "SERVICE_CONTROL_POLICY"
  content     = data.aws_iam_policy_document.ku_swt_guardrails_scp.json

  depends_on = [aws_organizations_organization.this]
}

resource "aws_organizations_policy_attachment" "ku_swt_guardrails" {
  policy_id = aws_organizations_policy.ku_swt_guardrails.id
  target_id = aws_organizations_account.ku_swt.id
}
