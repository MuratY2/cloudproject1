output "account_id" {
  value = local.account_id
}

output "state_bucket" {
  value = aws_s3_bucket.state.bucket
}

output "github_plan_role_arn" {
  value = aws_iam_role.github_plan.arn
}

output "github_deploy_role_arn" {
  value = aws_iam_role.github_deploy.arn
}

output "report_processor_role_arn" {
  value = aws_iam_role.report_processor.arn
}

output "api_role_arn" {
  value = aws_iam_role.api.arn
}

output "federation_audience" {
  value = var.federation_audience
}

# Pasted into backend.tf after the first apply to move this stack's state into the bucket.
output "backend_block" {
  value = <<-EOT
    terraform {
      backend "s3" {
        bucket       = "${aws_s3_bucket.state.bucket}"
        key          = "bootstrap/aws.tfstate"
        region       = "${var.region}"
        use_lockfile = true
      }
    }
  EOT
}
