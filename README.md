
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

### Which cloud runs what, and why

| Requirement | Service | Cloud | Why there |
|---|---|---|---|
| Web interface | S3 + CloudFront | AWS | Static files from a private bucket, HTTPS and security headers (CSP) at the edge, inside the free tier. |
| Backend API | Cloud Run | Google Cloud | Runs the API container, scales to zero, and has a free monthly allowance. |
| Database | Firestore (native mode) | Google Cloud | Next to the API, so task reads and writes never cross clouds; free tier. |
| Object storage | S3, private | AWS | Holds export snapshots and the generated CSV files; objects expire after 30 days. |
| Event-driven function | Lambda | AWS | Runs on the S3 `ObjectCreated` event for `reports/*.json`, not on HTTP. |
| Secrets | Secrets Manager | AWS | Stores the GA4 Measurement Protocol API secret that the function reads at runtime. |
| Authentication | Microsoft Entra ID | Microsoft | Single-tenant app registration; the API validates issuer, audience, signature, expiry and the `access_as_user` scope. |
| Analytics | Google Analytics 4 | Google | Page views and custom events from the browser, plus one server-side event from Lambda. |

The two clouds talk to each other without stored keys: the Cloud Run service account gets a Google-signed identity token and exchanges it with AWS STS (`AssumeRoleWithWebIdentity`) for short-lived credentials that can only write snapshots and read results in the exports bucket.

GA4 is opt-in. The frontend records `login`, `task_created`, `task_completed`, and `plan_exported` events. When the browser can supply a GA client and session ID, Lambda also sends `plan_export_processed` through the Measurement Protocol. Event payloads contain no task details or Entra account identifiers.

## Deployment

1. Use the dedicated Google Cloud homework project, the AWS homework account in `eu-north-1`, and the existing Microsoft Entra tenant. Terraform under `infra/bootstrap` sets up the remote state buckets, budgets, roles, Google workload identity pool, and Artifact Registry. Apply the bootstrap stacks once with the approved identities and then use their remote state.
2. The Microsoft Entra `github-deployer` registration uses a GitHub federated credential with subject `repo:MuratY2@92718895/cloudproject1@1477659936:ref:refs/heads/main`. It needs the Microsoft Graph application permission `Application.ReadWrite.OwnedBy` with administrator consent. The separate Study Planner sign-in registration is managed by Terraform.
3. Set these GitHub repository variables for Actions: `AWS_ACCOUNT_ID`, `GCP_PROJECT_ID`, `GCP_PROJECT_NUMBER`, `ENTRA_TENANT_ID`, `ENTRA_DEPLOYER_CLIENT_ID`, and `GA_MEASUREMENT_ID`.
4. Push to `main` or run the Deploy workflow. It applies AWS, configures the Entra sign-in registration, pushes the API image, applies Google Cloud, and publishes the frontend. The workflow summary prints the frontend and API URLs.
5. Use the frontend URL for the GA4 web stream. Put the web stream's Measurement Protocol secret in AWS Secrets Manager under `baas-auditor/ga4-measurement-protocol-api-secret`. Terraform provisions the secret without a value. Use the AWS CLI to enter the value securely and keep it out of Git, Terraform state, and workflow settings.
6. Sign in, opt in to analytics, add and complete a sample task, then export and download its CSV. Confirm the custom events appear in GA4 Realtime.

### Created by hand

Everything else is created by Terraform with remote state (S3 for the AWS and Entra stacks, GCS for the Google Cloud stack).

| Item | Why it is not in Terraform |
|---|---|
| AWS account, Google Cloud project and billing link, Microsoft Entra tenant | Terraform needs an existing account, project and tenant to run in. |
| First apply of `infra/bootstrap/aws` and `infra/bootstrap/gcp`, then state migration | These stacks create the state buckets and the CI identities, so they cannot be run by the pipeline the first time. Their state now lives in S3 and GCS. |
| Entra `github-deployer` registration, its GitHub federated credential and admin consent | It is the identity the pipeline uses to manage Entra; it cannot create itself. |
| GitHub Actions variables | Repository settings, not cloud resources. None of them are secrets. |
| GA4 property and web stream | There is no Terraform provider for GA4 administration in this setup. |
| GA4 Measurement Protocol secret value | Terraform creates the empty secret; the value is entered with the AWS CLI so it never appears in Git, Terraform state or workflow settings. |

The scoped GitHub roles and a few AWS resource names keep their original `baas-auditor` names; renaming them would recreate the resources.

Pull requests run the package checks and AWS and Google Cloud Terraform plans. They validate the Entra stack without deploying it. A push to `main` deploys with GitHub OIDC, delegated through Google for AWS and directly to Microsoft Entra for the sign-in registration. No cloud keys are stored in GitHub. (The AWS Free plan does not allow a custom OIDC identity provider, so GitHub signs in to Google first and AWS trusts the resulting Google identity token.)

The workflows check the SHA-256 of the Terraform download, and every stack has a committed `.terraform.lock.hcl`, so Terraform refuses a provider whose checksum differs from the locked one.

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

## Cost

| Service | Expected monthly cost at coursework volume |
|---|---|
| CloudFront, S3, Lambda, CloudWatch Logs | Free tier |
| Secrets Manager (one secret) | About USD 0.40 (free for the first 30 days) |
| Cloud Run (scales to zero, max one instance) | Free tier |
| Firestore | Free tier |
| Artifact Registry (last three images kept) | Free up to 0.5 GB, then USD 0.10 per GB |
| **Total** | **Under USD 1 per month** |

The API scales to zero and is limited to one instance. The bootstrap stacks provision a USD 5 AWS budget and a TRY 250 Google Cloud budget with email alerts.

### Actual cost (December 1–13, 2026)

Google Cloud: ₺8.17 of usage, fully covered by free-trial credits, so the total cost is ₺0.00.

![Google Cloud billing overview: ₺8.17 cost minus ₺8.17 credits, total ₺0.00](docs/cost-google-cloud.png)

AWS: no charges; the account is on the Free plan.

![AWS Cost Explorer showing $0.00](docs/cost-aws.png)

## Demo

Video: _link added after recording._ Destroy the app stacks in Google Cloud, Entra, and AWS order after the demo, then clean up the bootstrap resources when the shared state is no longer needed.

## Contribution

Solo project. MuratY2: application, infrastructure, CI/CD pipelines and documentation.
