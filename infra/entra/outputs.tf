output "tenant_id" {
  value = data.azuread_client_config.current.tenant_id
}

output "client_id" {
  value = azuread_application.app.client_id
}

output "api_scope" {
  value = "api://${azuread_application.app.client_id}/access_as_user"
}
