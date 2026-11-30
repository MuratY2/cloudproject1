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

variable "billing_account_id" {
  description = "Billing account linked to the project (for the budget alert), e.g. 0123AB-4567CD-89EF01."
  type        = string
}

variable "monthly_budget_usd" {
  type    = number
  default = 5
}
