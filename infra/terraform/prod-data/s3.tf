data "aws_caller_identity" "current" {}

data "aws_region" "current" {}

# 운영 GPX 저장용 S3 버킷 (계정-리전 네임스페이스, DevDeveloper의 ku-swt-production-* Explicit Deny 대상)
resource "aws_s3_bucket" "gpx" {
  bucket = format(
    "%s-%s-%s-an",
    var.gpx_bucket_prefix,
    data.aws_caller_identity.current.account_id,
    data.aws_region.current.region,
  )
  bucket_namespace = "account-regional"
  force_destroy    = false
}

resource "aws_s3_bucket_public_access_block" "gpx" {
  bucket = aws_s3_bucket.gpx.id

  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "gpx" {
  bucket = aws_s3_bucket.gpx.id

  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_versioning" "gpx" {
  bucket = aws_s3_bucket.gpx.id

  versioning_configuration {
    status = "Enabled"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "gpx" {
  bucket = aws_s3_bucket.gpx.id

  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "gpx" {
  bucket = aws_s3_bucket.gpx.id

  rule {
    id     = "cleanup-noncurrent-and-multipart"
    status = "Enabled"

    filter {}

    noncurrent_version_expiration {
      noncurrent_days = 90
    }

    abort_incomplete_multipart_upload {
      days_after_initiation = 7
    }
  }

  depends_on = [aws_s3_bucket_versioning.gpx]
}
