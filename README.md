
# Study Planner

Study Planner is a coursework app for keeping track of assignments and revision. Sign in with Microsoft Entra ID, add study tasks with optional due dates, mark them complete, and export the plan as a CSV.

## Architecture

```mermaid
flowchart LR
  browser[Browser]
  entra[Microsoft Entra ID]
  ga[Google Analytics 4]
  subgraph AWS["AWS · eu-north-1"]
    cloudfront[CloudFront]
    web[(Private S3 frontend)]
    reports[(Private S3 exports)]
    lambda[Lambda CSV processor]
    secret[Secrets Manager]
    cloudfront --> web
    reports -->|New JSON snapshot| lambda
    lambda -->|Write CSV| reports
    lambda -->|Read API secret| secret
  end
  subgraph GCP["Google Cloud · europe-west1"]
    api[Cloud Run planner API]
    tasks[(Firestore tasks)]
    registry[Artifact Registry]
    api --> tasks
    registry -.-> api
  end
  browser --> cloudfront
  browser -->|Sign in| entra
  browser -->|Entra access token| api
  api -->|Validate access token| entra
  api -->|Federated AWS credentials| reports
  browser -->|Opt-in events| ga
  lambda -->|Opt-in processed event| ga
```

CloudFront serves a private S3 origin over HTTPS. Cloud Run validates the access token and scopes every task and export to the signed-in user's Entra object ID. Firestore persists tasks under `users/{oid}/tasks/`. For exports, Cloud Run exchanges its Google identity token for short-lived AWS credentials and writes a JSON snapshot to S3. An S3 object-created event runs Lambda, which formats the CSV and writes it back to the private bucket. Cloud Run retrieves the CSV for the signed-in user. Export objects expire after 30 days.

GA4 is opt-in. The frontend records `login`, `task_created`, `task_completed`, and `plan_exported` events. When the browser can supply a GA client and session ID, Lambda also sends `plan_export_processed` through the Measurement Protocol. Event payloads contain no task details or Entra account identifiers.

## Deployment

1. Use the dedicated Google Cloud homework project, the AWS homework account in `eu-north-1`, and the existing Microsoft Entra tenant. Terraform under `infra/bootstrap` sets up the remote state buckets, budgets, roles, Google workload identity pool, and Artifact Registry. Apply the bootstrap stacks once with the approved identities and then use their remote state.
2. The Microsoft Entra `github-deployer` registration uses a GitHub federated credential with subject `repo:MuratY2@92718895/cloudproject1@1477659936:ref:refs/heads/main`. It needs the Microsoft Graph application permission `Application.ReadWrite.OwnedBy` with administrator consent. The separate Study Planner sign-in registration is managed by Terraform.
3. Set these GitHub repository variables for Actions: `AWS_ACCOUNT_ID`, `GCP_PROJECT_ID`, `GCP_PROJECT_NUMBER`, `ENTRA_TENANT_ID`, `ENTRA_DEPLOYER_CLIENT_ID`, and `GA_MEASUREMENT_ID`.
4. Push to `main` or run the Deploy workflow. It applies AWS, configures the Entra sign-in registration, pushes the API image, applies Google Cloud, and publishes the frontend. The workflow summary prints the frontend and API URLs.
5. Use the frontend URL for the GA4 web stream. Put the web stream's Measurement Protocol secret in AWS Secrets Manager under `baas-auditor/ga4-measurement-protocol-api-secret`. Terraform provisions the secret without a value. Use the AWS CLI to enter the value securely and keep it out of Git, Terraform state, and workflow settings.
6. Sign in, opt in to analytics, add and complete a sample task, then export and download its CSV. Confirm the custom events appear in GA4 Realtime.

The cloud accounts and billing link, initial Terraform bootstrap and state migration, GitHub deployment variables, Entra deployment registration with administrator consent, and GA4 property and web stream are one-time setup outside the application stacks. The GA4 secret value is entered separately. The scoped GitHub roles and a few AWS resource names use their original `baas-auditor` names.

Pull requests run the package checks and AWS and Google Cloud Terraform plans. They validate the Entra stack without deploying it. A push to `main` deploys with GitHub OIDC, delegated through Google for AWS and directly to Microsoft Entra for the sign-in registration.

## Local development

Use Node.js 22.19 or later.

```sh
cd backend
npm ci
npm run build
npm run serve
```

The local API binds to `127.0.0.1:4455`, uses in-memory storage, and prints a temporary bearer token. In a second terminal, build the frontend and put the token in the generated `dist/config.js` before serving it:

```sh
cd frontend
npm ci
npm run build
# Edit dist/config.js and replace REPLACE_WITH_LOCAL_TOKEN.
npx serve -l 5173 dist
```

The API and export processor tests use `npm test` from their package directories. The frontend is checked with `npm run typecheck` and `npm run build`.

## Cost and demo

The deployment scales the API to zero, limits it to one instance, and uses low-volume storage, requests, and logs. The target for the recording is under USD 5 before credits. The AWS USD 5 budget and Google Cloud TRY 250 budget are provisioned by the bootstrap stacks.

Actual cost screenshot and demo video will be added after recording. Destroy the app stacks in Google Cloud, Entra, and AWS order after the demo, then clean up the bootstrap resources when the shared state is no longer needed.

**Contributor** MuratY2
