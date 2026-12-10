terraform {
  required_version = ">= 1.6.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.0"
    }
  }
}

provider "aws" {
  region  = var.aws_region
  profile = var.aws_profile

  default_tags {
    tags = {
      project    = var.project_name
      managed_by = "terraform"
      stack      = "foundation"
    }
  }
}

# CloudFront용 ACM 인증서 발급 리전(us-east-1)
provider "aws" {
  alias   = "us_east_1"
  region  = "us-east-1"
  profile = var.aws_profile

  default_tags {
    tags = {
      project    = var.project_name
      managed_by = "terraform"
      stack      = "foundation"
    }
  }
}
