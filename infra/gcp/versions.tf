terraform {
  required_version = ">= 1.10.0, < 2.0.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.10"
    }
  }
  # bucket is passed with -backend-config (it contains the project ID).
  backend "gcs" {
    prefix = "app/gcp"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
  default_labels = {
    project = "baas-auditor"
    stack   = "app"
  }
}
