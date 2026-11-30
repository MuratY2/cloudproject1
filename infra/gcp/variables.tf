variable "project_id" {
  type = string
}

variable "region" {
  type    = string
  default = "europe-west1"
}

variable "image" {
  description = "Full container image reference for the scan API (pushed by CI)."
  type        = string
}

variable "aws_state_bucket" {
  description = "S3 bucket holding the AWS app and Entra stack states."
  type        = string
}
