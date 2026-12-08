output "project_number" {
  value = data.google_project.this.number
}

output "state_bucket" {
  value = google_storage_bucket.state.name
}

output "workload_identity_provider" {
  value = google_iam_workload_identity_pool_provider.github.name
}

output "github_plan_service_account" {
  value = google_service_account.github_plan.email
}

output "github_deploy_service_account" {
  value = google_service_account.github_deploy.email
}

output "github_service_account_ids" {
  value = {
    plan   = google_service_account.github_plan.unique_id
    deploy = google_service_account.github_deploy.unique_id
  }
}

output "artifact_registry" {
  value = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}"
}

output "api_runtime_service_account" {
  value = google_service_account.api_runtime.email
}

output "api_runtime_unique_id" {
  value = google_service_account.api_runtime.unique_id
}

output "backend_block" {
  value = <<-EOT
    terraform {
      backend "gcs" {
        bucket = "${google_storage_bucket.state.name}"
        prefix = "bootstrap/gcp"
      }
    }
  EOT
}
