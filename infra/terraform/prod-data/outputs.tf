output "gpx_bucket_name" {
  description = "생성된 운영 GPX S3 버킷 이름"
  value       = aws_s3_bucket.gpx.bucket
}

output "gpx_bucket_arn" {
  description = "생성된 운영 GPX S3 버킷 ARN"
  value       = aws_s3_bucket.gpx.arn
}

output "dynamodb_table_names" {
  description = "생성된 운영 DynamoDB 테이블 이름 목록"
  value = {
    user        = aws_dynamodb_table.user.name
    auth_data   = aws_dynamodb_table.auth_data.name
    course_data = aws_dynamodb_table.course_data.name
    user_course = aws_dynamodb_table.user_course.name
  }
}

output "dynamodb_table_arns" {
  description = "생성된 운영 DynamoDB 테이블 ARN 목록"
  value = {
    user        = aws_dynamodb_table.user.arn
    auth_data   = aws_dynamodb_table.auth_data.arn
    course_data = aws_dynamodb_table.course_data.arn
    user_course = aws_dynamodb_table.user_course.arn
  }
}
