output "monthly_budget_name" {
  description = "생성된 월 비용 예산 이름"
  value       = var.enable_budget ? aws_budgets_budget.monthly_cost[0].name : null
}

output "acm_regional_certificate_arn" {
  description = "ap-northeast-2 API Gateway용 ACM 인증서 ARN"
  value       = var.enable_domain_resources ? aws_acm_certificate.api_smartwalkingtour_site[0].arn : null
}

output "acm_cloudfront_certificate_arn" {
  description = "us-east-1 CloudFront용 ACM 인증서 ARN"
  value       = var.enable_domain_resources ? aws_acm_certificate.api_cloudfront[0].arn : null
}

output "acm_dns_validation_records" {
  description = "외부 DNS 또는 Management 계정 Route 53에 등록할 ACM 검증 레코드 목록"
  value       = var.enable_domain_resources ? values(local.acm_merged_dvos) : []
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
