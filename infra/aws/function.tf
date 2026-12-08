# Event-driven function: runs when a report object is created under reports/.

data "archive_file" "report_processor" {
  type        = "zip"
  source_dir  = var.lambda_package_dir
  output_path = "${path.module}/.build/report-processor.zip"
}

resource "aws_cloudwatch_log_group" "report_processor" {
  name              = "/aws/lambda/baas-auditor-report-processor"
  retention_in_days = 7
}

resource "aws_lambda_function" "report_processor" {
  function_name    = "baas-auditor-report-processor"
  role             = data.terraform_remote_state.aws_bootstrap.outputs.report_processor_role_arn
  runtime          = "nodejs22.x"
  handler          = "index.handler"
  architectures    = ["arm64"]
  filename         = data.archive_file.report_processor.output_path
  source_code_hash = data.archive_file.report_processor.output_base64sha256
  memory_size      = 256
  timeout          = 30

  environment {
    variables = {
      GA_MEASUREMENT_ID = var.ga_measurement_id
      GA_API_SECRET_ARN = aws_secretsmanager_secret.ga_api_secret.arn
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.report_processor.name
  }

}

resource "aws_lambda_permission" "reports_bucket" {
  statement_id   = "AllowReportsBucket"
  action         = "lambda:InvokeFunction"
  function_name  = aws_lambda_function.report_processor.function_name
  principal      = "s3.amazonaws.com"
  source_arn     = aws_s3_bucket.reports.arn
  source_account = local.account_id
}

resource "aws_s3_bucket_notification" "reports" {
  bucket = aws_s3_bucket.reports.id
  lambda_function {
    lambda_function_arn = aws_lambda_function.report_processor.arn
    events              = ["s3:ObjectCreated:*"]
    filter_prefix       = "reports/"
    filter_suffix       = ".json"
  }
  depends_on = [aws_lambda_permission.reports_bucket]
}
