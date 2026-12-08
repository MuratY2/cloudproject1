locals {
  frontend_bucket_arn = "arn:aws:s3:::baas-auditor-web-${local.account_id}"
  reports_bucket_arn  = "arn:aws:s3:::baas-auditor-reports-${local.account_id}"
  function_arn        = "arn:aws:lambda:${var.region}:${local.account_id}:function:baas-auditor-report-processor"
  function_role_arn   = "arn:aws:iam::${local.account_id}:role/baas-auditor-report-processor"
  log_group_arn       = "arn:aws:logs:${var.region}:${local.account_id}:log-group:/aws/lambda/baas-auditor-report-processor"
  ga_secret_arn       = "arn:aws:secretsmanager:${var.region}:${local.account_id}:secret:baas-auditor/ga4-measurement-protocol-api-secret-??????"
}

data "aws_iam_policy_document" "lambda_trust" {
  statement {
    actions = ["sts:AssumeRole"]
    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "report_processor" {
  name               = "baas-auditor-report-processor"
  assume_role_policy = data.aws_iam_policy_document.lambda_trust.json
}

data "aws_iam_policy_document" "report_processor" {
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${local.reports_bucket_arn}/reports/*"]
  }
  statement {
    actions   = ["s3:PutObject"]
    resources = ["${local.reports_bucket_arn}/processed/*"]
  }
  statement {
    actions   = ["secretsmanager:GetSecretValue"]
    resources = [local.ga_secret_arn]
  }
  statement {
    actions   = ["logs:CreateLogStream", "logs:PutLogEvents"]
    resources = ["${local.log_group_arn}:log-stream:*"]
  }
}

resource "aws_iam_role_policy" "report_processor" {
  name   = "report-processor"
  role   = aws_iam_role.report_processor.id
  policy = data.aws_iam_policy_document.report_processor.json
}

data "aws_iam_policy_document" "api_trust" {
  statement {
    actions = ["sts:AssumeRoleWithWebIdentity"]
    principals {
      type        = "Federated"
      identifiers = ["accounts.google.com"]
    }
    condition {
      test     = "StringEquals"
      variable = "accounts.google.com:aud"
      values   = [var.api_runtime_service_account_id]
    }
    condition {
      test     = "StringEquals"
      variable = "accounts.google.com:sub"
      values   = [var.api_runtime_service_account_id]
    }
    condition {
      test     = "StringEquals"
      variable = "accounts.google.com:oaud"
      values   = [var.federation_audience]
    }
  }
}

resource "aws_iam_role" "api" {
  name               = "baas-auditor-scan-api"
  assume_role_policy = data.aws_iam_policy_document.api_trust.json
}

data "aws_iam_policy_document" "api_access" {
  statement {
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = ["${local.reports_bucket_arn}/reports/*"]
  }
  statement {
    actions   = ["s3:GetObject"]
    resources = ["${local.reports_bucket_arn}/processed/*"]
  }
  # S3 returns 404 for missing reports only when the caller can list the bucket.
  statement {
    actions   = ["s3:ListBucket"]
    resources = [local.reports_bucket_arn]
  }
}

resource "aws_iam_role_policy" "api" {
  name   = "reports-access"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api_access.json
}
