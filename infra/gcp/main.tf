data "terraform_remote_state" "bootstrap" {
  backend = "gcs"
  config = {
    bucket = "${var.project_id}-tfstate"
    prefix = "bootstrap/gcp"
  }
}

data "terraform_remote_state" "aws" {
  backend = "s3"
  config = {
    bucket = var.aws_state_bucket
    key    = "app/aws.tfstate"
    region = "eu-central-1"
  }
}

data "terraform_remote_state" "entra" {
  backend = "s3"
  config = {
    bucket = var.aws_state_bucket
    key    = "app/entra.tfstate"
    region = "eu-central-1"
  }
}

locals {
  runtime_sa = data.terraform_remote_state.bootstrap.outputs.api_runtime_service_account
  aws        = data.terraform_remote_state.aws.outputs
  entra      = data.terraform_remote_state.entra.outputs
}

# ---------- Database: scan history ----------
resource "google_firestore_database" "default" {
  name                    = "(default)"
  location_id             = var.region
  type                    = "FIRESTORE_NATIVE"
  deletion_policy         = "DELETE"
  delete_protection_state = "DELETE_PROTECTION_DISABLED"
}

resource "google_project_iam_member" "runtime_firestore" {
  project = var.project_id
  role    = "roles/datastore.user"
  member  = "serviceAccount:${local.runtime_sa}"
}

# ---------- Backend: scan API ----------
resource "google_cloud_run_v2_service" "api" {
  name                = "scan-api"
  location            = var.region
  ingress             = "INGRESS_TRAFFIC_ALL"
  deletion_protection = false

  template {
    service_account                  = local.runtime_sa
    timeout                          = "300s"
    max_instance_request_concurrency = 4

    # Scan state lives in memory, so exactly one instance may serve requests.
    scaling {
      min_instance_count = 0
      max_instance_count = 1
    }

    containers {
      image = var.image
      ports {
        container_port = 8080
      }
      resources {
        limits = {
          cpu    = "1"
          memory = "1Gi"
        }
        cpu_idle          = true
        startup_cpu_boost = true
      }
      env {
        name  = "ENTRA_TENANT_ID"
        value = local.entra.tenant_id
      }
      env {
        name  = "ENTRA_CLIENT_ID"
        value = local.entra.client_id
      }
      env {
        name  = "ALLOWED_ORIGINS"
        value = local.aws.frontend_url
      }
      env {
        name  = "REPORTS_BUCKET"
        value = local.aws.reports_bucket
      }
      env {
        name  = "REPORTS_REGION"
        value = local.aws.region
      }
      env {
        name  = "AWS_ROLE_ARN"
        value = local.aws.api_role_arn
      }
      env {
        name  = "AWS_FEDERATION_AUDIENCE"
        value = local.aws.federation_audience
      }
      startup_probe {
        http_get {
          path = "/health"
        }
      }
    }
  }

  depends_on = [google_project_iam_member.runtime_firestore, google_firestore_database.default]
}

# The browser calls the API directly; every /api route requires a valid Entra token.
resource "google_cloud_run_v2_service_iam_member" "public" {
  name     = google_cloud_run_v2_service.api.name
  location = var.region
  role     = "roles/run.invoker"
  member   = "allUsers"
}
