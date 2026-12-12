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

variable "gpx_bucket_prefix" {
  description = "ku-swt 멤버 계정의 운영 GPX S3 버킷 접두사 (계정-리전 네임스페이스: <prefix>-<account_id>-<region>-an)"
  type        = string
  default     = "ku-swt-production-gpx"
}

variable "enable_pitr" {
  description = "운영 DynamoDB 테이블 Point-in-Time Recovery(PITR) 활성화 여부 (#68 연계)"
  type        = bool
  default     = true
}

variable "enable_deletion_protection" {
  description = "운영 DynamoDB 테이블 삭제 보호 활성화 여부 (#68 연계)"
  type        = bool
  default     = true
}

variable "table_names" {
  description = "운영 DynamoDB 테이블 이름 매핑"
  type = object({
    user        = string
    auth_data   = string
    course_data = string
    user_course = string
  })
  default = {
    user        = "USER_TABLE"
    auth_data   = "AUTH_DATA_TABLE"
    course_data = "COURSE_DATA_TABLE"
    user_course = "USER_COURSE_TABLE"
  }
}
