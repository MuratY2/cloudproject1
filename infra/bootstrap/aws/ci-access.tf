locals {
  cloudfront_resources = [
    "arn:aws:cloudfront::${local.account_id}:distribution/*",
    "arn:aws:cloudfront::${local.account_id}:origin-access-control/*",
    "arn:aws:cloudfront::${local.account_id}:response-headers-policy/*",
  ]
}

data "aws_iam_policy_document" "ci_plan" {
  statement {
    sid       = "StateBucketMetadata"
    actions   = ["s3:GetBucketLocation", "s3:ListBucket"]
    resources = [aws_s3_bucket.state.arn]
  }
  statement {
    sid     = "ReadTerraformState"
    actions = ["s3:GetObject"]
    resources = [
      "${aws_s3_bucket.state.arn}/bootstrap/aws.tfstate",
      "${aws_s3_bucket.state.arn}/app/*.tfstate",
      "${aws_s3_bucket.state.arn}/app/*.tflock",
    ]
  }
  statement {
    sid       = "StateLockFiles"
    actions   = ["s3:PutObject", "s3:DeleteObject"]
    resources = ["${aws_s3_bucket.state.arn}/app/*.tflock"]
  }
  statement {
    sid = "ReadAppBucketConfiguration"
    actions = [
      "s3:GetBucket*",
      "s3:GetAccelerateConfiguration",
      "s3:GetEncryptionConfiguration",
      "s3:GetLifecycleConfiguration",
      "s3:GetReplicationConfiguration",
      "s3:ListBucket",
    ]
    resources = [local.frontend_bucket_arn, local.reports_bucket_arn]
  }
  statement {
    sid = "DiscoverCloudFrontAndLogGroups"
    actions = [
      "cloudfront:GetCachePolicy",
      "cloudfront:ListCachePolicies",
      "logs:DescribeLogGroups",
    ]
    resources = ["*"]
  }
  statement {
    sid = "ReadCloudFrontConfiguration"
    actions = [
      "cloudfront:GetDistribution*",
      "cloudfront:GetOriginAccessControl*",
      "cloudfront:GetResponseHeadersPolicy*",
      "cloudfront:ListTagsForResource",
    ]
    resources = local.cloudfront_resources
  }
  statement {
    sid = "ReadReportFunctionConfiguration"
    actions = [
      "lambda:GetFunction",
      "lambda:GetFunctionCodeSigningConfig",
      "lambda:GetFunctionConfiguration",
      "lambda:GetPolicy",
      "lambda:ListTags",
      "lambda:ListVersionsByFunction",
    ]
    resources = [local.function_arn]
  }
  statement {
    sid       = "ReadAppLogTags"
    actions   = ["logs:ListTagsForResource", "logs:ListTagsLogGroup"]
    resources = [local.log_group_arn, "${local.log_group_arn}:*"]
  }
  statement {
    sid       = "ReadAnalyticsSecretMetadata"
    actions   = ["secretsmanager:DescribeSecret", "secretsmanager:GetResourcePolicy", "secretsmanager:ListSecretVersionIds"]
    resources = [local.ga_secret_arn]
  }
}

resource "aws_iam_role_policy" "plan_access" {
  name   = "homework-plan"
  role   = aws_iam_role.github_plan.id
  policy = data.aws_iam_policy_document.ci_plan.json
}

data "aws_iam_policy_document" "ci_deploy" {
  source_policy_documents = [data.aws_iam_policy_document.ci_plan.json]

  statement {
    sid       = "UpdateAppState"
    actions   = ["s3:PutObject"]
    resources = ["${aws_s3_bucket.state.arn}/app/*.tfstate"]
  }
  statement {
    sid = "ManageAppBuckets"
    actions = [
      "s3:CreateBucket",
      "s3:DeleteBucket",
      "s3:DeleteBucketPolicy",
      "s3:ListBucketMultipartUploads",
      "s3:ListBucketVersions",
      "s3:PutBucketNotification",
      "s3:PutBucketOwnershipControls",
      "s3:PutBucketPolicy",
      "s3:PutBucketPublicAccessBlock",
      "s3:PutBucketTagging",
      "s3:PutEncryptionConfiguration",
      "s3:PutLifecycleConfiguration",
    ]
    resources = [local.frontend_bucket_arn, local.reports_bucket_arn]
  }
  statement {
    sid       = "PublishFrontend"
    actions   = ["s3:AbortMultipartUpload", "s3:GetObject", "s3:PutObject"]
    resources = ["${local.frontend_bucket_arn}/*"]
  }
  statement {
    sid       = "CleanAppBuckets"
    actions   = ["s3:DeleteObject", "s3:DeleteObjectVersion"]
    resources = ["${local.frontend_bucket_arn}/*", "${local.reports_bucket_arn}/*"]
  }
  # CloudFront create APIs allocate IDs and do not support resource-level grants.
  statement {
    sid = "CreateCloudFrontResources"
    actions = [
      "cloudfront:CreateDistribution",
      "cloudfront:CreateOriginAccessControl",
      "cloudfront:CreateResponseHeadersPolicy",
    ]
    resources = ["*"]
  }
  statement {
    sid = "ManageCloudFrontResources"
    actions = [
      "cloudfront:CreateInvalidation",
      "cloudfront:DeleteDistribution",
      "cloudfront:DeleteOriginAccessControl",
      "cloudfront:DeleteResponseHeadersPolicy",
      "cloudfront:TagResource",
      "cloudfront:UntagResource",
      "cloudfront:UpdateDistribution",
      "cloudfront:UpdateOriginAccessControl",
      "cloudfront:UpdateResponseHeadersPolicy",
    ]
    resources = local.cloudfront_resources
  }
  statement {
    sid = "ManageReportFunction"
    actions = [
      "lambda:AddPermission",
      "lambda:CreateFunction",
      "lambda:DeleteFunction",
      "lambda:RemovePermission",
      "lambda:TagResource",
      "lambda:UntagResource",
      "lambda:UpdateFunctionCode",
      "lambda:UpdateFunctionConfiguration",
    ]
    resources = [local.function_arn]
  }
  statement {
    sid       = "ReadReportFunctionRole"
    actions   = ["iam:GetRole"]
    resources = [local.function_role_arn]
  }
  statement {
    sid       = "PassReportFunctionRole"
    actions   = ["iam:PassRole"]
    resources = [local.function_role_arn]
    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com"]
    }
  }
  statement {
    sid = "ManageReportLogGroup"
    actions = [
      "logs:CreateLogGroup",
      "logs:DeleteLogGroup",
      "logs:DeleteRetentionPolicy",
      "logs:PutRetentionPolicy",
      "logs:TagResource",
      "logs:UntagResource",
    ]
    resources = [local.log_group_arn, "${local.log_group_arn}:*"]
  }
  statement {
    sid       = "ManageAnalyticsSecret"
    actions   = ["secretsmanager:CreateSecret", "secretsmanager:DeleteSecret", "secretsmanager:RestoreSecret", "secretsmanager:TagResource", "secretsmanager:UntagResource", "secretsmanager:UpdateSecret"]
    resources = [local.ga_secret_arn]
  }
}

resource "aws_iam_role_policy" "deploy_access" {
  name   = "homework-deploy"
  role   = aws_iam_role.github_deploy.id
  policy = data.aws_iam_policy_document.ci_deploy.json
}
