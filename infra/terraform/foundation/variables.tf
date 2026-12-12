variable "aws_region" {
  description = "ku-swt 멤버 계정 기본 리전"
  type        = string
  default     = "ap-northeast-2"
}

variable "aws_profile" {
  description = "ku-swt 멤버 계정 작업용 AWS CLI 프로파일 (예: ku-swt-prod-admin, 미지정 시 AWS_PROFILE 환경 변수 사용)"
  type        = string
  default     = null
}

variable "project_name" {
  description = "프로젝트 식별자"
  type        = string
  default     = "ku-swt"
}

# ==============================================================================
# AWS Budgets
# ==============================================================================

variable "enable_budget" {
  description = "ku-swt 멤버 계정 월 비용 예산 알림 활성화 여부"
  type        = bool
  default     = true
}

variable "monthly_budget_limit_usd" {
  description = "월 비용 예산 상한(USD)"
  type        = string
  default     = "10"
}

variable "budget_alert_emails" {
  description = "월 비용 예산 알림을 받을 이메일 주소 목록 (*.tfvars에만 기입)"
  type        = list(string)
  default     = []
}

# ==============================================================================
# Domain / Route 53 / ACM / SES
# ==============================================================================

variable "create_route53_zone" {
  description = "ku-swt 멤버 계정 내에 domain_name 퍼블릭 Route 53 호스팅 존을 생성할지 여부"
  type        = bool
  default     = false
}

variable "enable_domain_resources" {
  description = "커스텀 도메인 ACM 인증서 및 SES 도메인 리소스 생성 여부 (도메인 활성화 전에는 false 유지)"
  type        = bool
  default     = false
}

variable "domain_name" {
  description = "서비스 루트 도메인 (SES 발신 도메인 및 API 서브도메인 기준)"
  type        = string
  default     = "ku-smartwalkingtour.site"
}

variable "api_subdomain" {
  description = "API 커스텀 도메인 서브도메인 접두사 (예: api -> api.<domain_name>)"
  type        = string
  default     = "api"
}

variable "manage_route53_records" {
  description = "ku-swt 멤버 계정 내 Route 53 Hosted Zone에 ACM·SES 검증 레코드를 자동 등록할지 여부"
  type        = bool
  default     = false
}

# ==============================================================================
# GitHub Actions OIDC
# ==============================================================================

variable "enable_github_oidc" {
  description = "GitHub Actions OIDC Provider 및 배포용 IAM Role 3개 생성 여부"
  type        = bool
  default     = true
}

variable "github_repository" {
  description = "GitHub Actions OIDC 신뢰 정책에서 허용할 저장소(owner/repo)"
  type        = string
  default     = "KU-smartwalkingtour/serverless-api"
}

variable "prod_dynamodb_table_names" {
  description = "dev 배포 Role에서 쓰기·삭제를 차단할 운영 DynamoDB 테이블 목록"
  type        = list(string)
  default = [
    "USER_TABLE",
    "AUTH_DATA_TABLE",
    "COURSE_DATA_TABLE",
    "USER_COURSE_TABLE",
  ]
}

variable "prod_gpx_bucket_prefix" {
  description = "운영 GPX S3 버킷 접두사 (ku-swt-production-gpx-<account_id>-<region>-an 보호용)"
  type        = string
  default     = "ku-swt-production-gpx"
}
