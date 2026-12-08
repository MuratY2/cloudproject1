output "frontend_bucket" {
  value = aws_s3_bucket.frontend.bucket
}

output "frontend_url" {
  value = "https://${aws_cloudfront_distribution.frontend.domain_name}"
}

output "cloudfront_distribution_id" {
  value = aws_cloudfront_distribution.frontend.id
}

output "reports_bucket" {
  value = aws_s3_bucket.reports.bucket
}

output "region" {
  value = var.region
}

output "api_role_arn" {
  value = data.terraform_remote_state.aws_bootstrap.outputs.api_role_arn
}

output "federation_audience" {
  value = data.terraform_remote_state.aws_bootstrap.outputs.federation_audience
}

output "report_processor_function" {
  value = aws_lambda_function.report_processor.function_name
}

output "ga_api_secret_arn" {
  value = aws_secretsmanager_secret.ga_api_secret.arn
}
