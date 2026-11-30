variable "aws_state_bucket" {
  description = "S3 bucket holding the AWS app stack state (for the front-end URL)."
  type        = string
}

variable "local_dev_origin" {
  description = "Extra SPA redirect origin for local development."
  type        = string
  default     = "http://localhost:5173"
}
