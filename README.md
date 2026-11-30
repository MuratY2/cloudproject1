# baas-auditor — multi-cloud term project

A web app that checks a website's Supabase / Firebase / REST backend for data that is readable
without signing in (anonymous table reads, exposed storage buckets, leaked privileged keys).
Users sign in with Microsoft Entra ID, run a scan, and get a stored report and a scan history.

The scanner itself is read-only: automatic table checks are count-only, rows are fetched only when the
user asks, and write tests are disabled. Only scan sites you own or are authorized to test
(see [backend/AUTHORIZATION.md](backend/AUTHORIZATION.md)).

**Demo video:** _link added after recording_

## Architecture

```mermaid
flowchart LR
  user([Browser])
  subgraph AWS["AWS (eu-central-1)"]
    cf[CloudFront] --> web[(S3: static front end)]
    reports[(S3: private reports bucket)]
    fn[Lambda: report processor]
    sm[Secrets Manager: GA4 API secret]
    role[IAM role for the scan API]
  end
  subgraph GCP["Google Cloud (europe-west1)"]
    run[Cloud Run: scan API]
    fs[(Firestore: scan history)]
    ar[Artifact Registry]
  end
  entra[Microsoft Entra ID]
  ga[Google Analytics 4]

  user -->|loads app| cf
  user -->|sign-in| entra
  user -->|API calls + Entra access token| run
  user -->|gtag events| ga
  run -->|validates token signature| entra
  run -->|scan history| fs
  run -->|Google identity token → AssumeRoleWithWebIdentity| role
  run -->|PUT reports/user/scan.json| reports
  reports -->|ObjectCreated event| fn
  fn -->|processed/user/scan.html + summary| reports
  fn -->|reads secret| sm
  fn -->|Measurement Protocol event| ga
  ar -.->|image| run
```

### Which component runs where, and why

| Requirement | Service | Cloud | Why there |
|---|---|---|---|
| Web interface | S3 + CloudFront | AWS | Static files, HTTPS, security headers (CSP) at the edge, free tier covers it. |
| Backend API | Cloud Run | Google Cloud | The scanner needs a full container with Chromium for optional browser capture; Cloud Run runs it and scales to zero. |
| Database | Firestore (native) | Google Cloud | Same cloud as the API, so no cross-cloud hop on every history read; free tier. |
| Object storage | S3 (private) | AWS | Holds full JSON reports and the generated HTML reports; only reachable through short-lived presigned links. |
| Event-driven function | Lambda | AWS | Triggered by `s3:ObjectCreated` on `reports/*.json`, not by HTTP. Builds the HTML report and summary. |
| Secrets | Secrets Manager | AWS | GA4 Measurement Protocol API secret read by the function at runtime. |
| Authentication | Entra ID (single tenant) | Microsoft | Required by the brief. The API validates every access token (issuer, audience, signature, expiry, scope). |
| Analytics | GA4 | Google | Page views plus custom events: `scan_started`, `scan_completed`, `history_viewed`, `report_opened`, `login`, and the server-side `report_processed`. |

### How the two clouds talk

The Cloud Run service writes reports into the AWS bucket **without any stored AWS keys**. Its service
account requests a Google-signed identity token from the metadata server and exchanges it with AWS STS
(`AssumeRoleWithWebIdentity`). The IAM role's trust policy only accepts tokens whose subject is that
exact service account and whose audience is `baas-auditor-aws-federation`
([infra/aws/reports.tf](infra/aws/reports.tf), [backend/src/server/cloud-store.ts](backend/src/server/cloud-store.ts)).
The API then reads the Lambda's output back from the same bucket to show the processing status in the history view.

## Repository layout

```
backend/                     Scan API (Node 22, TypeScript), CLI, tests, Dockerfile
frontend/                    Static front end: dashboard page, MSAL sign-in, GA4, build script
functions/report-processor/  Lambda triggered by new report objects
infra/bootstrap/aws          One-time: state bucket, GitHub OIDC roles, budget
infra/bootstrap/gcp          One-time: APIs, state bucket, Workload Identity Federation, registry, runtime identity, budget
infra/aws                    Front end, reports bucket, Lambda, secret, cross-cloud role
infra/entra                  Entra ID app registration
infra/gcp                    Firestore, Cloud Run
.github/workflows            CI (checks + terraform plan on PRs), CD (apply + deploy on main)
```

## Infrastructure as code

Every cloud resource is created by Terraform. State is remote: AWS and Entra stacks in S3
(with S3-native locking), Google Cloud stacks in GCS. The bootstrap stacks are applied once by hand,
because they create the state buckets and the identities the pipeline uses; their state is then
migrated into those buckets.

Apply order on every deploy: `infra/aws` → `infra/entra` → image build → `infra/gcp` → front-end upload.
Stacks read each other's outputs through `terraform_remote_state`.

### Created by hand (and why)

| Item | Why not Terraform |
|---|---|
| Google Cloud project + billing link | Terraform needs an existing project to run in. |
| Entra tenant (from a free Azure account) | A tenant cannot be created through the Entra API. |
| Entra app registration `github-deployer` with GitHub federated credentials and the Graph permission `Application.ReadWrite.OwnedBy` (admin consent) | It is the identity the pipeline uses to manage Entra; it cannot create itself. |
| First apply of `infra/bootstrap/*` | Creates the state buckets and CI identities; applied once from CloudShell, then state is moved to the bucket. |
| GitHub repository variables | Repository settings, not cloud resources. |
| GA4 property, web stream and Measurement Protocol API secret value | No Terraform provider for GA4 admin in this setup; the secret value must stay out of code, so it is set once with the AWS CLI. |
| Budget alerts | Defined in the bootstrap stacks (`aws_budgets_budget`, `google_billing_budget`). |

## CI/CD

- **Pull request to `main`** ([pull-request.yml](.github/workflows/pull-request.yml)): build, typecheck and test
  all three packages, build the container image, `terraform fmt -check`, then `terraform plan` for all three stacks
  with read-only roles.
- **Push to `main`** ([deploy.yml](.github/workflows/deploy.yml)): the same checks, then apply, push the image and
  publish the front end.
- Cloud access uses OIDC only: an AWS IAM role per job type (plan roles accept PRs and `main`, deploy roles only `main`),
  Google Workload Identity Federation, and an Entra federated credential. No cloud keys are stored in GitHub.

## Deploying from scratch

Prerequisites: AWS account, Google Cloud project with billing, Microsoft Entra tenant, GA4 property.

1. **AWS bootstrap** (AWS CloudShell with a copy of this repository; install Terraform 1.16.x first):
   ```bash
   cd infra/bootstrap/aws
   terraform init
   terraform apply -var budget_email=you@example.com
   terraform output -raw backend_block > backend.tf
   terraform init -migrate-state -force-copy
   ```
2. **Google Cloud bootstrap** (Cloud Shell with a copy of this repository; Terraform is preinstalled):
   ```bash
   cd infra/bootstrap/gcp
   terraform init
   terraform apply -var project_id=PROJECT_ID -var billing_account_id=BILLING_ACCOUNT_ID
   terraform output -raw backend_block > backend.tf
   terraform init -migrate-state -force-copy
   ```
3. **Entra deployer**: Entra admin center → App registrations → New registration `github-deployer`
   (single tenant). Certificates & secrets → Federated credentials → GitHub Actions: organization `MuratY2`,
   repository `cloudproject1`, one credential for branch `main` and one for entity type *Pull request*.
   API permissions → Microsoft Graph → Application permissions → `Application.ReadWrite.OwnedBy` → Grant admin consent.
4. **GitHub repository variables** (Settings → Secrets and variables → Actions → Variables):
   `AWS_ACCOUNT_ID`, `GCP_PROJECT_ID`, `GCP_PROJECT_NUMBER`, `ENTRA_TENANT_ID`,
   `ENTRA_DEPLOYER_CLIENT_ID`, `GA_MEASUREMENT_ID`. None of these are secrets.
5. Push to `main`. The deploy workflow creates everything else and prints the front-end URL.
6. **GA4 API secret** (GA4 → Admin → Data streams → Measurement Protocol API secrets), stored once:
   ```bash
   aws secretsmanager put-secret-value --secret-id baas-auditor/ga4-measurement-protocol-api-secret --secret-string 'VALUE'
   ```

Tear down after use: `terraform destroy` in `infra/gcp`, `infra/entra`, `infra/aws` (in that order), then the bootstraps.

## Local development

```bash
cd backend && npm ci && npm run build && npm run serve
```
The API prints a local bearer token. Put it in `frontend/public/config.local.js`, then:
```bash
cd frontend && npm ci && npm run build && npx serve -l 5173 dist
```
Tests: `npm test` in `backend/`, `frontend/` and `functions/report-processor/`.

## Cost

| Service | Expected monthly cost |
|---|---|
| CloudFront, S3, Lambda | Free tier |
| Secrets Manager (1 secret) | about USD 0.40 (first 30 days free) |
| Cloud Run (scales to zero, max 1 instance) | Free tier |
| Firestore | Free tier |
| Artifact Registry (about 1.5 GB image, last 3 kept) | about USD 0.10–0.30 |
| **Total** | **under USD 1** |

Budget alerts at USD 5 exist on both accounts. Screenshot of actual cost: _added at the end of the project_.

## Contribution

Solo project — MuratY2: application, infrastructure, pipelines and documentation.
