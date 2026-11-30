variable "region" {
  type    = string
  default = "eu-central-1"
}

variable "gcp_state_bucket" {
  description = "GCS bucket holding the Google Cloud bootstrap state (for the API runtime identity)."
  type        = string
}

variable "ga_measurement_id" {
  description = "GA4 web stream measurement ID (public), used by the report function's server-side event."
  type        = string
  default     = ""
}

variable "federation_audience" {
  description = "Audience of the Google identity token the scan API presents to AWS STS."
  type        = string
  default     = "baas-auditor-aws-federation"
}

variable "report_retention_days" {
  type    = number
  default = 30
}

variable "lambda_package_dir" {
  description = "Directory containing the built report-processor bundle (index.mjs)."
  type        = string
  default     = "../../functions/report-processor/dist"
}
