variable "region" {
  type    = string
  default = "eu-north-1"
}

variable "github_service_account_ids" {
  description = "Google service account unique IDs from the GCP bootstrap output."
  type = object({
    plan   = string
    deploy = string
  })

  validation {
    condition     = var.github_service_account_ids.plan != var.github_service_account_ids.deploy && alltrue([for id in values(var.github_service_account_ids) : can(regex("^[0-9]+$", id))])
    error_message = "Provide distinct numeric Google service account IDs for plan and deploy."
  }
}

variable "budget_email" {
  description = "Address that receives budget alerts. Pass on the command line; do not commit it."
  type        = string
}

variable "api_runtime_service_account_id" {
  description = "Google service account unique ID of the Cloud Run runtime from the GCP bootstrap."
  type        = string

  validation {
    condition     = can(regex("^[0-9]+$", var.api_runtime_service_account_id))
    error_message = "Provide the numeric Google service account ID of the Cloud Run runtime."
  }
}

variable "federation_audience" {
  description = "Audience of the Google identity token the scan API presents to AWS STS."
  type        = string
  default     = "baas-auditor-aws-federation"
}

variable "monthly_budget_usd" {
  type    = number
  default = 5
}
