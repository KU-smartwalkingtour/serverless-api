variable "aws_region" {
  description = "Management 계정의 기본 리전 (IAM Identity Center 인스턴스 리전과 일치해야 함)"
  type        = string
  default     = "ap-northeast-2"
}

variable "aws_profile" {
  description = "Management 계정 작업용 AWS CLI 프로파일 (미지정 시 AWS_PROFILE 환경 변수 사용)"
  type        = string
  default     = null
}

variable "project_name" {
  description = "프로젝트 식별자"
  type        = string
  default     = "ku-swt"
}

variable "member_account_name" {
  description = "생성할 프로젝트 전용 AWS 멤버 계정 이름"
  type        = string
  default     = "ku-swt"
}

variable "member_account_email" {
  description = "신규 멤버 계정에 사용할 고유 이메일 주소 (다른 AWS 계정과 중복 불가, *.tfvars에만 기입)"
  type        = string
  sensitive   = true
}

variable "allowed_regions" {
  description = "멤버 계정에서 허용할 AWS 리전 목록 (CloudFront·WAF·ACM용 us-east-1 포함)"
  type        = list(string)
  default     = ["ap-northeast-2", "us-east-1"]
}

variable "enable_sso" {
  description = "IAM Identity Center(SSO) 리소스 생성 여부 (1차 apply 후 콘솔/CLI에서 SSO 인스턴스 활성화 뒤 true로 전환)"
  type        = bool
  default     = false
}

variable "assign_prod_readonly_to_developers" {
  description = "ku-swt-developers 그룹에 ProdReadOnly 권한 세트를 함께 할당할지 여부"
  type        = bool
  default     = true
}

variable "sso_users" {
  description = "IAM Identity Center에 생성할 팀원 목록 (실제 이름·이메일은 *.tfvars에만 기입)"
  type = map(object({
    display_name  = string
    given_name    = string
    family_name   = string
    email         = string
    is_prod_admin = optional(bool, false)
  }))
  default = {}
}

variable "prod_dynamodb_table_names" {
  description = "단일 멤버 계정 공존 기간 동안 DevDeveloper의 쓰기·삭제를 차단할 운영 DynamoDB 테이블 목록"
  type        = list(string)
  default = [
    "USER_TABLE",
    "AUTH_DATA_TABLE",
    "COURSE_DATA_TABLE",
    "USER_COURSE_TABLE",
  ]
}

variable "prod_gpx_bucket_name" {
  description = "단일 멤버 계정 공존 기간 동안 DevDeveloper의 쓰기·삭제를 차단할 운영 GPX S3 버킷 이름"
  type        = string
  default     = "ku-smartwalkingtour-seoultrail-gpxstorage-bucket"
}
