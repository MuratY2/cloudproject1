terraform {
  backend "s3" {
    bucket       = "baas-auditor-tfstate-714494642151"
    key          = "bootstrap/aws.tfstate"
    region       = "eu-north-1"
    use_lockfile = true
  }
}
