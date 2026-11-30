variable "region" {
  type    = string
  default = "eu-central-1"
}

variable "github_repository" {
  description = "owner/name of the repository whose workflows may assume the deploy roles."
  type        = string
  default     = "MuratY2/cloudproject1"
}

variable "budget_email" {
  description = "Address that receives budget alerts. Pass on the command line; do not commit it."
  type        = string
}

variable "monthly_budget_usd" {
  type    = number
  default = 5
}
