# 기존 Management 계정 운영 DynamoDB 4개 테이블과 동일한 키·GSI 스키마 정의
# 생성 시점에 PITR과 삭제 보호를 활성화한다 (#68 연계).

# 1. USER_TABLE: 사용자 프로필 및 활동 누적(추후 #69에서 누적값 이전)
resource "aws_dynamodb_table" "user" {
  name                        = var.table_names.user
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "user_id"
  range_key                   = "sort_key"
  deletion_protection_enabled = var.enable_deletion_protection

  attribute {
    name = "user_id"
    type = "S"
  }

  attribute {
    name = "sort_key"
    type = "S"
  }

  attribute {
    name = "email"
    type = "S"
  }

  global_secondary_index {
    name            = "EmailIndex"
    projection_type = "ALL"

    key_schema {
      attribute_name = "email"
      key_type       = "HASH"
    }
  }

  point_in_time_recovery {
    enabled = var.enable_pitr
  }

  server_side_encryption {
    enabled = true
  }
}

# 2. AUTH_DATA_TABLE: 레거시 인증 데이터 (무손실 이관 후 #69에서 백업 및 폐기 예정)
resource "aws_dynamodb_table" "auth_data" {
  name                        = var.table_names.auth_data
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "user_id"
  range_key                   = "sort_key"
  deletion_protection_enabled = var.enable_deletion_protection

  attribute {
    name = "user_id"
    type = "S"
  }

  attribute {
    name = "sort_key"
    type = "S"
  }

  attribute {
    name = "email"
    type = "S"
  }

  attribute {
    name = "token_hash"
    type = "S"
  }

  global_secondary_index {
    name            = "TokenHashIndex"
    projection_type = "ALL"

    key_schema {
      attribute_name = "token_hash"
      key_type       = "HASH"
    }
  }

  global_secondary_index {
    name            = "auth_email_index"
    projection_type = "ALL"

    key_schema {
      attribute_name = "email"
      key_type       = "HASH"
    }
  }

  point_in_time_recovery {
    enabled = var.enable_pitr
  }

  server_side_encryption {
    enabled = true
  }
}

# 3. COURSE_DATA_TABLE: 코스 메타데이터
resource "aws_dynamodb_table" "course_data" {
  name                        = var.table_names.course_data
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "course_id"
  deletion_protection_enabled = var.enable_deletion_protection

  attribute {
    name = "course_id"
    type = "S"
  }

  point_in_time_recovery {
    enabled = var.enable_pitr
  }

  server_side_encryption {
    enabled = true
  }
}

# 4. USER_COURSE_TABLE: 관심 코스·최근 조회 코스·걷기 기록
resource "aws_dynamodb_table" "user_course" {
  name                        = var.table_names.user_course
  billing_mode                = "PAY_PER_REQUEST"
  hash_key                    = "user_id"
  range_key                   = "sort_key"
  deletion_protection_enabled = var.enable_deletion_protection

  attribute {
    name = "user_id"
    type = "S"
  }

  attribute {
    name = "sort_key"
    type = "S"
  }

  attribute {
    name = "saved_at"
    type = "S"
  }

  attribute {
    name = "updated_at"
    type = "S"
  }

  global_secondary_index {
    name            = "usercourse_saved_at_index"
    projection_type = "ALL"

    key_schema {
      attribute_name = "user_id"
      key_type       = "HASH"
    }

    key_schema {
      attribute_name = "saved_at"
      key_type       = "RANGE"
    }
  }

  global_secondary_index {
    name            = "usercourse_updated_at_index"
    projection_type = "ALL"

    key_schema {
      attribute_name = "user_id"
      key_type       = "HASH"
    }

    key_schema {
      attribute_name = "updated_at"
      key_type       = "RANGE"
    }
  }

  point_in_time_recovery {
    enabled = var.enable_pitr
  }

  server_side_encryption {
    enabled = true
  }
}
