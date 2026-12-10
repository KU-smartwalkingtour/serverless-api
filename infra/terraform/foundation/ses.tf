# SES 도메인 자격 증명 및 DKIM (ap-northeast-2)
resource "aws_ses_domain_identity" "this" {
  count = var.enable_domain_resources ? 1 : 0

  domain = var.domain_name
}

resource "aws_ses_domain_dkim" "this" {
  count = var.enable_domain_resources ? 1 : 0

  domain = aws_ses_domain_identity.this[0].domain
}

# ku-swt 멤버 계정 내부 Route 53 Hosted Zone 사용 시에만 자동 레코드 등록
resource "aws_route53_record" "ses_verification" {
  count = var.enable_domain_resources && var.manage_route53_records ? 1 : 0

  allow_overwrite = true
  zone_id         = data.aws_route53_zone.smartwalkingtour_site[0].zone_id
  name            = "_amazonses.${var.domain_name}"
  type            = "TXT"
  ttl             = 600
  records         = [aws_ses_domain_identity.this[0].verification_token]
}

resource "aws_route53_record" "ses_dkim" {
  count = var.enable_domain_resources && var.manage_route53_records ? 3 : 0

  allow_overwrite = true
  zone_id         = data.aws_route53_zone.smartwalkingtour_site[0].zone_id
  name            = "${aws_ses_domain_dkim.this[0].dkim_tokens[count.index]}._domainkey.${var.domain_name}"
  type            = "CNAME"
  ttl             = 600
  records         = ["${aws_ses_domain_dkim.this[0].dkim_tokens[count.index]}.dkim.amazonses.com"]
}

resource "aws_ses_domain_identity_verification" "this" {
  count = var.enable_domain_resources && var.manage_route53_records ? 1 : 0

  domain = aws_ses_domain_identity.this[0].id

  depends_on = [aws_route53_record.ses_verification]
}
