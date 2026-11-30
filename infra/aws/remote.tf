data "terraform_remote_state" "gcp_bootstrap" {
  backend = "gcs"
  config = {
    bucket = var.gcp_state_bucket
    prefix = "bootstrap/gcp"
  }
}

data "aws_caller_identity" "current" {}

locals {
  account_id      = data.aws_caller_identity.current.account_id
  api_runtime_id  = data.terraform_remote_state.gcp_bootstrap.outputs.api_runtime_unique_id
  frontend_bucket = "baas-auditor-web-${local.account_id}"
  reports_bucket  = "baas-auditor-reports-${local.account_id}"
}
