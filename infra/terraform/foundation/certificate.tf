locals {
  api_domain_name = "${var.api_subdomain}.${var.domain_name}"

  acm_dvos = var.enable_domain_resources ? {
    for dvo in aws_acm_certificate.api_smartwalkingtour_site[0].domain_validation_options :
    dvo.domain_name => {
      domain_name = dvo.domain_name
      name        = dvo.resource_record_name
      type        = dvo.resource_record_type
      value       = dvo.resource_record_value
    }
  } : {}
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

resource "aws_route53_record" "api_smartwalkingtour_site_validation_record" {
  for_each = var.enable_domain_resources && var.manage_route53_records ? local.acm_dvos : {}

  allow_overwrite = true
  name            = each.value.name
  records         = [each.value.value]
  ttl             = 60
  type            = each.value.type
  zone_id         = local.route53_zone_id
}

resource "aws_acm_certificate_validation" "api_smartwalkingtour_site" {
  count = var.enable_domain_resources && var.manage_route53_records ? 1 : 0

  certificate_arn         = aws_acm_certificate.api_smartwalkingtour_site[0].arn
  validation_record_fqdns = [for r in aws_route53_record.api_smartwalkingtour_site_validation_record : r.fqdn]
}
