# Private report storage. The scan API on Cloud Run writes reports/<user>/<scan>.json;
# the report-processor function writes processed/<user>/<scan>.{html,summary.json}.

resource "aws_s3_bucket" "reports" {
  bucket        = local.reports_bucket
  force_destroy = true
}

resource "aws_s3_bucket_public_access_block" "reports" {
  bucket                  = aws_s3_bucket.reports.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

resource "aws_s3_bucket_ownership_controls" "reports" {
  bucket = aws_s3_bucket.reports.id
  rule {
    object_ownership = "BucketOwnerEnforced"
  }
}

resource "aws_s3_bucket_server_side_encryption_configuration" "reports" {
  bucket = aws_s3_bucket.reports.id
  rule {
    apply_server_side_encryption_by_default {
      sse_algorithm = "AES256"
    }
  }
}

resource "aws_s3_bucket_lifecycle_configuration" "reports" {
  bucket = aws_s3_bucket.reports.id
  rule {
    id     = "expire-reports"
    status = "Enabled"
    filter {}
    expiration {
      days = var.report_retention_days
    }
  }
}

# ---------- Cross-cloud access: Cloud Run service account -> IAM role ----------
# The API presents a Google-signed identity token (no stored AWS keys). The trust
# policy pins the exact service account (unique ID) and token audience.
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
      values   = [local.api_runtime_id]
    }
    condition {
      test     = "StringEquals"
      variable = "accounts.google.com:sub"
      values   = [local.api_runtime_id]
    }
    condition {
      test     = "StringEquals"
      variable = "accounts.google.com:oaud"
      values   = [var.federation_audience]
    }
  }
}

resource "aws_iam_role" "api" {
  name                 = "baas-auditor-scan-api"
  assume_role_policy   = data.aws_iam_policy_document.api_trust.json
  max_session_duration = 3600
}

data "aws_iam_policy_document" "api_access" {
  statement {
    sid       = "WriteAndReadReports"
    actions   = ["s3:PutObject", "s3:GetObject"]
    resources = ["${aws_s3_bucket.reports.arn}/reports/*"]
  }
  statement {
    sid       = "ReadProcessedOutput"
    actions   = ["s3:GetObject"]
    resources = ["${aws_s3_bucket.reports.arn}/processed/*"]
  }
  # Without ListBucket, S3 answers 403 instead of 404 for objects that do not exist yet
  # (reports that are still being processed). Listing reveals only key names in this bucket.
  statement {
    sid       = "DistinguishMissingObjects"
    actions   = ["s3:ListBucket"]
    resources = [aws_s3_bucket.reports.arn]
  }
}

resource "aws_iam_role_policy" "api" {
  name   = "reports-access"
  role   = aws_iam_role.api.id
  policy = data.aws_iam_policy_document.api_access.json
}
