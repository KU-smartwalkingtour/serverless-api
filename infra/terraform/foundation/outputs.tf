output "monthly_budget_name" {
  description = "생성된 월 비용 예산 이름"
  value       = var.enable_budget ? aws_budgets_budget.monthly_cost[0].name : null
}

output "route53_zone_id" {
  description = "생성된 Route 53 퍼블릭 호스팅 존 ID"
  value       = var.create_route53_zone ? aws_route53_zone.this[0].zone_id : null
}

output "route53_name_servers" {
  description = "도메인 등록 기관에 위임 등록할 Route 53 네임서버(NS) 4개"
  value       = var.create_route53_zone ? aws_route53_zone.this[0].name_servers : []
}

output "acm_regional_certificate_arn" {
  description = "ap-northeast-2 API Gateway용 ACM 인증서 ARN"
  value       = var.enable_domain_resources ? aws_acm_certificate.api_smartwalkingtour_site[0].arn : null
}

output "acm_dns_validation_records" {
  description = "외부 DNS 또는 Management 계정 Route 53에 등록할 ACM 검증 레코드 목록"
  value       = var.enable_domain_resources ? values(local.acm_dvos) : []
}

output "ses_domain_identity_arn" {
  description = "SES 도메인 자격 증명 ARN (sst.config.ts Cognito DEVELOPER 이메일 설정 참조)"
  value       = var.enable_domain_resources ? aws_ses_domain_identity.this[0].arn : null
}

output "ses_dns_verification_records" {
  description = "외부 DNS 또는 Management 계정 Route 53에 등록할 SES 도메인·DKIM 검증 레코드 목록"
  value = var.enable_domain_resources ? concat(
    [
      {
        name  = "_amazonses.${var.domain_name}"
        type  = "TXT"
        value = aws_ses_domain_identity.this[0].verification_token
      }
    ],
    [
      for token in aws_ses_domain_dkim.this[0].dkim_tokens : {
        name  = "${token}._domainkey.${var.domain_name}"
        type  = "CNAME"
        value = "${token}.dkim.amazonses.com"
      }
    ]
  ) : []
}

output "github_oidc_provider_arn" {
  description = "GitHub Actions OIDC Provider ARN"
  value       = var.enable_github_oidc ? aws_iam_openid_connect_provider.github_actions[0].arn : null
}

output "github_actions_dev_deploy_role_arn" {
  description = "dev Environment 배포용 GitHub Actions IAM Role ARN (Environment Secret AWS_DEPLOY_ROLE_ARN에 등록)"
  value       = var.enable_github_oidc ? aws_iam_role.github_actions_dev_deploy[0].arn : null
}

output "github_actions_dev_diff_role_arn" {
  description = "PR dev diff 읽기 전용 GitHub Actions IAM Role ARN (Repository Secret AWS_DIFF_ROLE_ARN에 등록)"
  value       = var.enable_github_oidc ? aws_iam_role.github_actions_dev_diff[0].arn : null
}

output "github_actions_prod_deploy_role_arn" {
  description = "production Environment 배포용 GitHub Actions IAM Role ARN (Environment Secret AWS_DEPLOY_ROLE_ARN에 등록)"
  value       = var.enable_github_oidc ? aws_iam_role.github_actions_prod_deploy[0].arn : null
}
