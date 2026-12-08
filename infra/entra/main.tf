# Entra ID app registration used for sign-in. One registration acts as both the
# single-page client and the API: the SPA requests api://<client id>/access_as_user
# and the planner API validates that token. Single tenant: only accounts of this
# directory can sign in.

data "terraform_remote_state" "aws" {
  backend = "s3"
  config = {
    bucket = var.aws_state_bucket
    key    = "app/aws.tfstate"
    region = "eu-north-1"
  }
}

data "azuread_client_config" "current" {}

resource "random_uuid" "access_as_user" {}

resource "azuread_application" "app" {
  display_name     = "Study Planner"
  sign_in_audience = "AzureADMyOrg"
  owners           = [data.azuread_client_config.current.object_id]

  api {
    requested_access_token_version = 2
    oauth2_permission_scope {
      id                         = random_uuid.access_as_user.result
      value                      = "access_as_user"
      type                       = "User"
      enabled                    = true
      admin_consent_display_name = "Use the Study Planner API"
      admin_consent_description  = "Manage study tasks and export your plan."
      user_consent_display_name  = "Use the Study Planner API"
      user_consent_description   = "Manage study tasks and export your plan."
    }
  }

  single_page_application {
    redirect_uris = [
      "${data.terraform_remote_state.aws.outputs.frontend_url}/",
      "${data.terraform_remote_state.aws.outputs.frontend_url}/auth-redirect.html",
      "${var.local_dev_origin}/",
      "${var.local_dev_origin}/auth-redirect.html",
    ]
  }

  lifecycle {
    ignore_changes = [identifier_uris]
  }
}

resource "azuread_application_identifier_uri" "api" {
  application_id = azuread_application.app.id
  identifier_uri = "api://${azuread_application.app.client_id}"
}

resource "azuread_service_principal" "app" {
  client_id = azuread_application.app.client_id
  owners    = [data.azuread_client_config.current.object_id]
}
