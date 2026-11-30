# GA4 Measurement Protocol API secret. Terraform creates only the empty secret;
# the value is set once outside the code (see README) and read by the function at runtime.
resource "aws_secretsmanager_secret" "ga_api_secret" {
  name                    = "baas-auditor/ga4-measurement-protocol-api-secret"
  description             = "GA4 Measurement Protocol API secret used by the report-processor function."
  recovery_window_in_days = 0
}
