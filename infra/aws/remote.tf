data "terraform_remote_state" "aws_bootstrap" {
  backend = "s3"
  config = {
    bucket = "baas-auditor-tfstate-${local.account_id}"
    key    = "bootstrap/aws.tfstate"
    region = var.region
  }
}

data "aws_caller_identity" "current" {}

locals {
  account_id      = data.aws_caller_identity.current.account_id
  frontend_bucket = "baas-auditor-web-${local.account_id}"
  reports_bucket  = "baas-auditor-reports-${local.account_id}"
}
