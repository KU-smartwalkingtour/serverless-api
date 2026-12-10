# ku-swt 멤버 계정 내 Route 53 퍼블릭 호스팅 존
# 1단계: create_route53_zone = true, enable_domain_resources = false로 apply하여 네임서버(route53_name_servers) 확보
# 2단계: 도메인 등록 기관에 NS 4개 등록·전파 후 enable_domain_resources = true, manage_route53_records = true로 apply
resource "aws_route53_zone" "this" {
  count = var.create_route53_zone ? 1 : 0

  name    = var.domain_name
  comment = "Managed by Terraform (${var.project_name} foundation)"
}

# 기존 호스팅 존 참조 (create_route53_zone = false이고 manage_route53_records = true일 때만 조회)
data "aws_route53_zone" "smartwalkingtour_site" {
  count = !var.create_route53_zone && var.enable_domain_resources && var.manage_route53_records ? 1 : 0

  name         = var.domain_name
  private_zone = false
}

locals {
  route53_zone_id = var.create_route53_zone ? aws_route53_zone.this[0].zone_id : (
    var.enable_domain_resources && var.manage_route53_records ? data.aws_route53_zone.smartwalkingtour_site[0].zone_id : null
  )
}
