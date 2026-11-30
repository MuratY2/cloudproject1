terraform {
  required_version = ">= 1.10.0, < 2.0.0"
  required_providers {
    azuread = {
      source  = "hashicorp/azuread"
      version = "~> 3.9"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }
  # Stored next to the AWS state; bucket is passed with -backend-config.
  backend "s3" {
    key          = "app/entra.tfstate"
    region       = "eu-central-1"
    use_lockfile = true
  }
}

# Authenticates through GitHub OIDC (ARM_USE_OIDC, ARM_CLIENT_ID, ARM_TENANT_ID) in CI.
provider "azuread" {}
