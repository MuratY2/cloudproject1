variable "project_id" {
  description = "The Google Cloud project created for this app (by hand, with billing linked)."
  type        = string
}

variable "region" {
  type    = string
  default = "europe-west1"
}

variable "github_repository" {
  type    = string
  default = "MuratY2/cloudproject1"
}

variable "github_owner_id" {
  description = "GitHub owner ID included in the immutable OIDC subject."
  type        = string
  default     = "92718895"
}

variable "github_repository_id" {
  description = "GitHub repository ID included in the immutable OIDC subject."
  type        = string
  default     = "1477659936"
}

variable "billing_account_id" {
  description = "Billing account linked to the project (for the budget alert), e.g. 0123AB-4567CD-89EF01."
  type        = string
}

variable "budget_currency_code" {
  description = "ISO 4217 currency of the linked Cloud Billing account."
  type        = string
  default     = "USD"
}

variable "monthly_budget_amount" {
  description = "Monthly budget in whole units of the linked billing account's currency."
  type        = number
  default     = 5
}
