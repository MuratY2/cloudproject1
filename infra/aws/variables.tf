variable "region" {
  type    = string
  default = "eu-north-1"
}

variable "ga_measurement_id" {
  description = "GA4 web stream measurement ID (public), used by the report function's server-side event."
  type        = string
  default     = ""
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
