# One-time foundation, applied by hand from Cloud Shell (see README): APIs, the
# remote-state bucket, GitHub Workload Identity Federation, CI service accounts,
# the container registry, the API's runtime identity and the budget alert.

data "google_project" "this" {
  project_id = var.project_id
}

locals {
  apis = [
    "artifactregistry.googleapis.com",
    "billingbudgets.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "firestore.googleapis.com",
    "iam.googleapis.com",
    "iamcredentials.googleapis.com",
    "run.googleapis.com",
    "serviceusage.googleapis.com",
    "storage.googleapis.com",
    "sts.googleapis.com",
  ]
}

resource "google_project_service" "apis" {
  for_each           = toset(local.apis)
  service            = each.value
  disable_on_destroy = false
}

# ---------- Remote state ----------
resource "google_storage_bucket" "state" {
  name                        = "${var.project_id}-tfstate"
  location                    = var.region
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false
  versioning {
    enabled = true
  }
  lifecycle_rule {
    condition {
      num_newer_versions = 10
    }
    action {
      type = "Delete"
    }
  }
}

# ---------- GitHub Actions Workload Identity Federation ----------
resource "google_iam_workload_identity_pool" "github" {
  workload_identity_pool_id = "github"
  display_name              = "GitHub Actions"
  depends_on                = [google_project_service.apis]
}

resource "google_iam_workload_identity_pool_provider" "github" {
  workload_identity_pool_id          = google_iam_workload_identity_pool.github.workload_identity_pool_id
  workload_identity_pool_provider_id = "github-oidc"
  display_name                       = "GitHub OIDC"
  attribute_mapping = {
    "google.subject"       = "assertion.sub"
    "attribute.repository" = "assertion.repository"
    "attribute.ref"        = "assertion.ref"
  }
  attribute_condition = "assertion.repository == '${var.github_repository}'"
  oidc {
    issuer_uri = "https://token.actions.githubusercontent.com"
  }
}

resource "google_service_account" "github_plan" {
  account_id   = "github-plan"
  display_name = "GitHub Actions - terraform plan"
}

resource "google_service_account" "github_deploy" {
  account_id   = "github-deploy"
  display_name = "GitHub Actions - deploy"
}

locals {
  pool           = google_iam_workload_identity_pool.github.name
  github_subject = "repo:${split("/", var.github_repository)[0]}@${var.github_owner_id}/${split("/", var.github_repository)[1]}@${var.github_repository_id}"
}

# Pull requests and main may impersonate the plan account; only main may deploy.
resource "google_service_account_iam_member" "plan_wif" {
  for_each           = toset(["pull_request", "ref:refs/heads/main"])
  service_account_id = google_service_account.github_plan.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principal://iam.googleapis.com/${local.pool}/subject/${local.github_subject}:${each.value}"
}

resource "google_service_account_iam_member" "deploy_wif" {
  service_account_id = google_service_account.github_deploy.name
  role               = "roles/iam.workloadIdentityUser"
  member             = "principal://iam.googleapis.com/${local.pool}/subject/${local.github_subject}:ref:refs/heads/main"
}

resource "google_storage_bucket_iam_member" "plan_state" {
  bucket = google_storage_bucket.state.name
  role   = "roles/storage.objectViewer"
  member = google_service_account.github_plan.member
}

resource "google_storage_bucket_iam_member" "plan_lock" {
  bucket = google_storage_bucket.state.name
  role   = "roles/storage.objectUser"
  member = google_service_account.github_plan.member

  condition {
    title      = "terraform_lock_files"
    expression = "resource.name.endsWith('.tflock')"
  }
}

resource "google_storage_bucket_iam_member" "deploy_state" {
  bucket = google_storage_bucket.state.name
  role   = "roles/storage.objectAdmin"
  member = google_service_account.github_deploy.member
}

resource "google_project_iam_member" "plan_run" {
  project = var.project_id
  role    = "roles/run.viewer"
  member  = google_service_account.github_plan.member
}

resource "google_project_iam_member" "deploy_run" {
  project = var.project_id
  role    = "roles/run.admin"
  member  = google_service_account.github_deploy.member
}

resource "google_project_iam_custom_role" "firestore_plan" {
  project     = var.project_id
  role_id     = "homeworkFirestorePlan"
  title       = "Homework Firestore plan"
  permissions = ["datastore.databases.getMetadata"]
}

resource "google_project_iam_custom_role" "firestore_deploy" {
  project = var.project_id
  role_id = "homeworkFirestoreDeploy"
  title   = "Homework Firestore deployment"
  permissions = [
    "datastore.databases.create",
    "datastore.databases.delete",
    "datastore.databases.getMetadata",
    "datastore.databases.update",
    "datastore.operations.get",
  ]
}

resource "google_project_iam_member" "plan_firestore" {
  project = var.project_id
  role    = google_project_iam_custom_role.firestore_plan.name
  member  = google_service_account.github_plan.member
}

resource "google_project_iam_member" "deploy_firestore" {
  project = var.project_id
  role    = google_project_iam_custom_role.firestore_deploy.name
  member  = google_service_account.github_deploy.member
}

# ---------- Container registry ----------
resource "google_artifact_registry_repository" "images" {
  repository_id = "baas-auditor"
  format        = "DOCKER"
  location      = var.region
  depends_on    = [google_project_service.apis]

  cleanup_policy_dry_run = false
  cleanup_policies {
    id     = "keep-latest-3"
    action = "KEEP"
    most_recent_versions {
      keep_count = 3
    }
  }
  cleanup_policies {
    id     = "delete-older"
    action = "DELETE"
    condition {
      older_than = "86400s"
    }
  }
}

resource "google_artifact_registry_repository_iam_member" "deploy_images" {
  project    = var.project_id
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.repository_id
  role       = "roles/artifactregistry.writer"
  member     = google_service_account.github_deploy.member
}

# ---------- API runtime identity ----------
# Created here (not in the app stack) because the AWS stack trusts its unique ID
# before the Cloud Run service exists.
resource "google_service_account" "api_runtime" {
  account_id   = "scan-api"
  display_name = "Scan API (Cloud Run runtime)"
}

resource "google_project_iam_member" "runtime_firestore" {
  project = var.project_id
  role    = "roles/datastore.user"
  member  = google_service_account.api_runtime.member
}

resource "google_service_account_iam_member" "deploy_acts_as_runtime" {
  service_account_id = google_service_account.api_runtime.name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.github_deploy.member
}

# ---------- Cost guard ----------
resource "google_billing_budget" "monthly" {
  billing_account = var.billing_account_id
  display_name    = "baas-auditor-monthly"
  budget_filter {
    projects = ["projects/${data.google_project.this.number}"]
  }
  amount {
    specified_amount {
      currency_code = var.budget_currency_code
      units         = tostring(var.monthly_budget_amount)
    }
  }
  threshold_rules {
    threshold_percent = 0.5
  }
  threshold_rules {
    threshold_percent = 1.0
  }
  threshold_rules {
    threshold_percent = 1.0
    spend_basis       = "FORECASTED_SPEND"
  }
  depends_on = [google_project_service.apis["billingbudgets.googleapis.com"]]
}
