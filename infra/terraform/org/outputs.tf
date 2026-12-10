output "organization_id" {
  description = "AWS Organization ID"
  value       = aws_organizations_organization.this.id
}

output "ku_swt_member_account_id" {
  description = "생성된 ku-swt 멤버 계정 ID"
  value       = aws_organizations_account.ku_swt.id
}

output "ku_swt_member_assume_role_arn" {
  description = "Management 계정에서 ku-swt 멤버 계정으로 진입할 AssumeRole ARN"
  value       = "arn:aws:iam::${aws_organizations_account.ku_swt.id}:role/OrganizationAccountAccessRole"
}

output "guardrails_scp_id" {
  description = "ku-swt 멤버 계정에 부착된 가드레일 SCP ID"
  value       = aws_organizations_policy.ku_swt_guardrails.id
}

output "sso_instance_arn" {
  description = "연결된 IAM Identity Center 인스턴스 ARN"
  value       = local.sso_instance_arn
}

output "sso_permission_set_arns" {
  description = "생성된 SSO Permission Set ARN 목록"
  value = var.enable_sso ? {
    prod_infra_admin = aws_ssoadmin_permission_set.prod_infra_admin[0].arn
    prod_read_only   = aws_ssoadmin_permission_set.prod_read_only[0].arn
    dev_developer    = aws_ssoadmin_permission_set.dev_developer[0].arn
  } : {}
}
