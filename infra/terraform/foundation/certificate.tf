locals {
  api_domain_name = "${var.api_subdomain}.${var.domain_name}"

  acm_regional_dvos = var.enable_domain_resources ? {
    for dvo in aws_acm_certificate.api_smartwalkingtour_site[0].domain_validation_options :
    dvo.resource_record_name => {
      domain_name = dvo.domain_name
      name        = dvo.resource_record_name
      type        = dvo.resource_record_type
      value       = dvo.resource_record_value
    }
  } : {}

  acm_cloudfront_dvos = var.enable_domain_resources ? {
    for dvo in aws_acm_certificate.api_cloudfront[0].domain_validation_options :
    dvo.resource_record_name => {
      domain_name = dvo.domain_name
      name        = dvo.resource_record_name
      type        = dvo.resource_record_type
      value       = dvo.resource_record_value
    }
  } : {}

  # ap-northeast-2와 us-east-1 인증서의 검증 CNAME이 동일할 수 있으므로 레코드명 기준으로 중복 제거
  acm_merged_dvos = merge(local.acm_regional_dvos, local.acm_cloudfront_dvos)
}

# API Gateway 리전 커스텀 도메인용 ACM 인증서 (ap-northeast-2)
resource "aws_acm_certificate" "api_smartwalkingtour_site" {
  count = var.enable_domain_resources ? 1 : 0

  domain_name       = local.api_domain_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# CloudFront용 ACM 인증서 (us-east-1)
resource "aws_acm_certificate" "api_cloudfront" {
  count    = var.enable_domain_resources ? 1 : 0
  provider = aws.us_east_1

  domain_name       = local.api_domain_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

# ku-swt 멤버 계정 내부에 Route 53 Hosted Zone이 있을 때만 조회
data "aws_route53_zone" "smartwalkingtour_site" {
  count = var.enable_domain_resources && var.manage_route53_records ? 1 : 0

  name         = var.domain_name
  private_zone = false
}

resource "aws_route53_record" "api_smartwalkingtour_site_validation_record" {
  for_each = var.enable_domain_resources && var.manage_route53_records ? local.acm_merged_dvos : {}

  allow_overwrite = true
  name            = each.value.name
  records         = [each.value.value]
  ttl             = 60
  type            = each.value.type
  zone_id         = data.aws_route53_zone.smartwalkingtour_site[0].zone_id
}

resource "aws_acm_certificate_validation" "api_smartwalkingtour_site" {
  count = var.enable_domain_resources && var.manage_route53_records ? 1 : 0

  certificate_arn         = aws_acm_certificate.api_smartwalkingtour_site[0].arn
  validation_record_fqdns = [for r in aws_route53_record.api_smartwalkingtour_site_validation_record : r.fqdn]
}

resource "aws_acm_certificate_validation" "api_cloudfront" {
  count    = var.enable_domain_resources && var.manage_route53_records ? 1 : 0
  provider = aws.us_east_1

  certificate_arn         = aws_acm_certificate.api_cloudfront[0].arn
  validation_record_fqdns = [for r in aws_route53_record.api_smartwalkingtour_site_validation_record : r.fqdn]
}
