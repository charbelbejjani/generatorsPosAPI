# HLD – Build, Containerization, CI/CD & Hosting (GCP)

Scope: backend (`generatorsPosAPI`) + frontend (`generatorsPos`).
Status: Phases 1, 2, 4 and 6 are complete; staging and production both work (user-confirmed). Phase 3 infrastructure and data are in place, with cleanup and verification items remaining. Phase 5 deployed production successfully; rollback remains untested. Next: Phase 7 (domain and DNS) and Phase 8 (monitoring and alerts).

**Legend – who does what**
- 🧑 **[YOU]** = manual, one-time action in the GCP Console / billing / registrar (things an assistant cannot or should not do on your behalf: paying, owning accounts, clicking consent screens).
- 🤖 **[ME]** = things I can author/change in the codebase (Dockerfiles, workflows, `firebase.json`, scripts) once you approve the plan.

Decisions already made with you:
| Question | Decision |
|---|---|
| Budget | Low (~$5–15/mo target; flagged where this is tight) |
| Environments | Staging + Production |
| Database | Cloud SQL (managed MySQL) |
| GCP project | Created, with billing linked |
| Domain registrar | No preference — recommend one |

---

## 1. Stack recap (what we're deploying)

| Component | Repo | Tech | Build output |
|---|---|---|---|
| API | `generatorsPosAPI` | Node 20 + Express + TypeScript + Prisma (MySQL) | `tsc` → `dist/*.js`, needs Prisma Client generated |
| Web app | `generatorsPos` | CRA (React 18) + TypeScript | `react-scripts build` → static `build/` (HTML/JS/CSS) |
| DB | — | MySQL (via Prisma, `DATABASE_URL`) | — |
| E2E tests | `generatorsPos/cypress` | Cypress, hits a running FE+API (`baseUrl: http://localhost:3000`) | — |

Key facts that shape the design:
- FE reads `process.env.REACT_APP_API_BASE_URL` **at build time** (`src/api/apiClient.ts`, defaults to `http://localhost:4000`). CRA bakes this into the JS bundle — it cannot be changed at container-start time like a backend env var. This means **FE images are environment-specific builds**, not "one image promoted across environments."
- API already mounts everything under `/api` (`src/index.ts`) and reads `CLIENT_ORIGIN` for CORS and `DATABASE_URL`/`PORT` for config — no code changes needed for containerization itself.
- Neither repo has a `Dockerfile` or `.github/workflows` yet — this is a greenfield DevOps setup.

---

## 2. Target architecture (recommended)

```mermaid
flowchart LR
    subgraph Users
        U[Browser]
    end

    subgraph "Firebase Hosting (Blaze plan, 2 sites)"
        FES[pos-app-staging]
        FEP[pos-app-prod]
    end

    subgraph "Cloud Run (europe-west1)"
        APIS[pos-api-staging]
        APIP[pos-api-prod]
    end

    subgraph "Cloud SQL (1 instance, shared-core)"
        DBS[(db: pos_staging)]
        DBP[(db: pos_prod)]
    end

    AR[Artifact Registry\npos-images/api]
    SM[Secret Manager]

    U -->|staging.yourdomain.com| FES
    U -->|yourdomain.com / app.yourdomain.com| FEP
    FES -->|rewrite /api/**| APIS
    FEP -->|rewrite /api/**| APIP
    APIS --> DBS
    APIP --> DBP
    APIS -.secrets.-> SM
    APIP -.secrets.-> SM

    GH[GitHub Actions] -->|build & push| AR
    AR -->|deploy| APIS
    AR -->|deploy| APIP
    GH -->|deploy| FES
    GH -->|deploy| FEP
```

**Why this shape (vs. alternatives), given the low budget:**

| Decision | Chosen | Alternative considered | Why not |
|---|---|---|---|
| API hosting | **Cloud Run** (serverless, scale-to-zero) | GKE / Compute Engine VM | GKE has a cluster management overhead and no free tier; a VM is always-billed and you'd manage OS patching/Docker/Nginx yourself. Cloud Run bills per request and has a generous always-free tier — best fit for low traffic + low budget + "new to DevOps". |
| FE hosting | **Firebase Hosting** (2 sites, same GCP project) | Cloud Storage + Cloud Load Balancer + CDN | A Global HTTPS Load Balancer has a **fixed ~$18+/mo** charge just for existing, before any traffic — that alone blows the budget. Firebase Hosting gives free CDN, free managed SSL, and (important) **can rewrite `/api/**` straight to Cloud Run**, so the FE and API share one origin/domain with zero CORS configuration and no `REACT_APP_API_BASE_URL` per-environment juggling (leave it empty → relative calls). |
| DB | **Cloud SQL, 1 instance, 2 logical databases** (`pos_staging`, `pos_prod`) with separate DB users/grants | 2 separate Cloud SQL instances (one per env) | You explicitly chose Cloud SQL (managed) over self-hosting. A single smallest-tier instance (shared-core) hosting two schemas keeps you to **one fixed monthly cost** instead of two, which matters a lot at a "low" budget. Isolation is still enforced at the DB-user/grant level so staging credentials cannot touch the prod schema. |
| GCP project layout | **1 project**, resources suffixed `-staging` / `-prod` | 1 project per environment | Project-per-env is the textbook best practice for strong isolation, but doubles setup (billing links, API enablement, Workload Identity pools) for a first DevOps project. Documented as a future upgrade path (§9). |
| Registry | **Artifact Registry** | Docker Hub | Artifact Registry is same-project, IAM-integrated, no extra account, and Cloud Run pulls from it natively with no extra auth wiring. |

> Firebase Hosting → Cloud Run rewrites require the Hosting site to be on the **Blaze** (pay-as-you-go) plan, not Spark. This does **not** mean a fixed monthly fee — Blaze is metered and the same generous no-cost tiers still apply (10 GiB/mo transfer, etc.). You simply must link a Cloud Billing account, which you'll already have for Cloud Run/Cloud SQL anyway.

### Why a single domain avoids a whole class of problems
Because the FE calls relative `/api/...` and Firebase Hosting rewrites those paths server-side to Cloud Run, the browser only ever talks to one origin (`app.yourdomain.com`). That means: no CORS preflight config to maintain, no separate TLS cert/domain-mapping for the API, and the FE build becomes environment-agnostic for the API URL (only `REACT_APP_API_BASE_URL=""` everywhere).

*(Alternative B, briefly: if you later need the API reachable directly — e.g. a future mobile app — add a second, direct path: Cloud Run "domain mapping" for `api.yourdomain.com`. That still works alongside the Firebase rewrite; it's additive, not a redesign.)*

---

## 3. Build & Docker design

### 3.1 Backend image (`generatorsPosAPI`)
Multi-stage `Dockerfile` (to be added at repo root):

```
Stage 1 "builder"  (node:20-alpine)
  - npm ci
  - npx prisma generate
  - npm run build            # tsc -> dist/

Stage 2 "runtime"   (node:20-alpine)
  - npm ci --omit=dev
  - copy dist/, prisma/ (schema + generated client), package.json
  - npx prisma generate       # regenerate client for runtime deps only, or copy from builder
  - non-root user
  - EXPOSE 8080 (Cloud Run expects the container to listen on $PORT, default 8080)
  - CMD ["node", "dist/index.js"]
```

Notes / small code changes needed:
- `src/index.ts` already uses `process.env.PORT`, good — but **Cloud Run injects `PORT=8080`**; nothing to change, just don't hardcode 4000 in the container.
- Add a lightweight `GET /health` route (not `/healthz`: Cloud Run reserves paths ending in "z" and answers them with a Google 404 before they reach the container) returning `200 ok` — used for Cloud Run startup/liveness probing and CI smoke tests.
- `.dockerignore` excluding `node_modules`, `dist`, `.env*`, `bruno*`.

### 3.2 Frontend "image" (`generatorsPos`)
No container needed for the recommended design — Firebase Hosting serves static files directly (no Dockerfile, no server to run/patch). CI builds `npm run build` with the right `REACT_APP_*` values (an `.env.production`/`.env.staging` pair, not committed with secrets since none of today's FE env vars are sensitive) and uploads the `build/` folder via the Firebase CLI/GitHub Action.

*(If you later switch to Alternative B serving the FE from a container, it's a 5-line Nginx-on-alpine Dockerfile — noted here only so the option is visible, not recommended now.)*

### 3.3 Image tagging & registry layout
- Artifact Registry repo: `europe-west1-docker.pkg.dev/<PROJECT_ID>/pos-images/api`
- Tag scheme: `:<git-sha>` for every build (immutable), plus a moving `:staging-latest` / `:prod-latest` tag for convenience. Cloud Run is always deployed by the immutable SHA tag, never `:latest`, so rollbacks are just "redeploy previous SHA".

---

## 4. CI/CD design (GitHub Actions)

### 4.1 Branching → environment mapping
| Branch | Target |
|---|---|
| `develop` | staging (auto-deploy on push) |
| `main` | production (auto-deploy via the GitHub **Environment**; no required reviewer by user choice) |
| PRs | build + unit/type-check only, no deploy |

### 4.2 Backend workflow (`generatorsPosAPI/.github/workflows/deploy.yml`)
Jobs, in order:
1. **build-test** — `npm ci`, `npx tsc --noEmit`, (add real tests later), `npx prisma validate`.
2. **docker-build-push** — Buildx build using the Dockerfile above, push to Artifact Registry tagged with `${{ github.sha }}`.
3. **migrate** — runs `npx prisma migrate deploy` against the target DB. Connects from the runner using the **Cloud SQL Auth Proxy** (official `google-github-actions/get-gke-credentials`-style action or the `cloud-sql-proxy` binary) so no public IP allow-listing of GitHub's dynamic IPs is needed.
4. **deploy** — `google-github-actions/deploy-cloudrun` pointing at `pos-api-staging` or `pos-api-prod`, passing the new image tag, `--set-secrets` for DB URL/JWT secret (from Secret Manager), `--add-cloudsql-instances`.
5. **smoke-test** — `curl` the deployed `/health`; optionally run the existing Cypress `login.cy.ts` against the **staging** URL only (not prod) as a post-deploy check.

### 4.3 Frontend workflow (`generatorsPos/.github/workflows/deploy.yml`)
1. **build-test** — `npm ci`, `npx tsc --noEmit`, CRA build with the environment-specific `.env` file.
2. **deploy** — `FirebaseExtended/action-hosting-deploy` targeting the `pos-app-staging` or `pos-app-prod` Firebase Hosting site.
3. For PRs (optional nice-to-have): Firebase Hosting **preview channels** give every PR a throwaway preview URL automatically via the same action — useful for visual review before merge, at no extra infra cost.

### 4.4 Authentication: GitHub Actions → GCP
Recommended: **Workload Identity Federation (WIF)** — no long-lived JSON service-account key stored in GitHub Secrets at all; GitHub's OIDC token is exchanged for short-lived GCP credentials per run. Slightly more one-time setup (a Workload Identity Pool + Provider + 1-2 deploy service accounts), but it's the current best practice and avoids the single biggest leaked-credential risk in CI/CD. I'll document the exact `gcloud` commands for this setup when we implement (§9, Phase 0).

Two deploy service accounts (least privilege, not `Owner`/`Editor`):
| SA | Roles |
|---|---|
| `gh-deploy-staging@` | `roles/run.developer`, `roles/artifactregistry.writer`, `roles/cloudsql.client`, `roles/secretmanager.secretAccessor` (staging secrets only), `roles/firebasehosting.admin` |
| `gh-deploy-prod@` | same roles, bound only to prod resources/secrets |

### 4.5 Secrets inventory
| Secret | Lives in | Used by |
|---|---|---|
| `DATABASE_URL` (staging/prod) | Secret Manager | Cloud Run API (mounted as env var) |
| `JWT_SECRET` (staging/prod) | Secret Manager | Cloud Run API |
| `WIF_PROVIDER`, `WIF_SERVICE_ACCOUNT` | GitHub Actions repo/environment secrets | GH Actions auth step |
| `FIREBASE_PROJECT_ID` | GitHub Actions secrets | FE deploy action |
| none (DB password, API keys) should ever be committed to `.env` files in git — `.env.example` stays as a template only, as today. |

---

## 5. Database & migrations

- **Instance**: Cloud SQL for MySQL 8, shared-core tier (e.g. `db-f1-micro`/`db-g1-small` class), single zone (no HA replica — acceptable at this budget; documented as an upgrade path, not a recommendation to skip backups).
- **Two logical databases** on the one instance: `pos_staging`, `pos_prod`, each with its own MySQL user and grants scoped to only its own schema.
- **Backups**: automated daily backups + binary logging for point-in-time recovery (small extra storage cost, worth it — this is the system of record for client/payment data per the existing `HLD_Aadad_And_Payment_Collection.md`).
- **Connectivity**:
  - From Cloud Run → Cloud SQL: built-in Cloud Run ⇄ Cloud SQL integration (`--add-cloudsql-instances`), using the Unix-socket connector — no VPC connector needed, no public IP exposure required.
  - From GitHub Actions (migrations only) → Cloud SQL: short-lived Cloud SQL Auth Proxy in the CI job, authenticated via the same WIF service account (`roles/cloudsql.client`).
- **Migration safety**: `prisma migrate deploy` runs as its own CI job *before* the new Cloud Run revision gets traffic, so a failed migration blocks the deploy rather than shipping code that expects a schema that isn't there yet.

---

## 6. Domain & DNS plan

1. 🧑 **[YOU]** buy the domain. No strong preference needed from you — recommend **Cloudflare Registrar** (at-cost pricing, no markup, easy DNS UI) or any registrar you already use; DNS can be managed wherever Firebase tells you to point records regardless of registrar.
2. Suggested subdomain layout:
   - `app.yourdomain.com` (or apex `yourdomain.com`) → Firebase Hosting site `pos-app-prod`
   - `staging.yourdomain.com` → Firebase Hosting site `pos-app-staging`
3. 🧑 **[YOU]** add the DNS records Firebase gives you (TXT for domain verification, then A/AAAA or CNAME) — this is a console click-through step tied to your registrar login, so it's manual either way.
4. SSL is automatic & free (Firebase-managed certificates, auto-renewed) — nothing to maintain.

---

## 7. Observability, cost control & security

- **Logging**: Cloud Run writes stdout/stderr to Cloud Logging automatically — no agent to install.
- **Uptime & alerting**: Cloud Monitoring uptime check on `app.yourdomain.com` and `/health`, email alert on failure (free tier covers this at low volume).
- **Budget alert**: 🧑 **[YOU]** set a GCP Billing budget alert (e.g. at $10/$20) — given the "low budget" target, this is the single most important 5-minute safety net to set up on day one, before anything else is deployed.
- **IAM**: no human or CI identity gets `Owner`/`Editor`; every role above is scoped to the specific resource type it needs.
- **Secrets rotation**: JWT secret and DB passwords are Secret Manager *versions* — rotating means adding a new version and redeploying, no code change.

---

## 8. Cost estimate (indicative, region/usage-dependent)

| Item | Est. monthly cost |
|---|---|
| Cloud Run (2 services, scale-to-zero, low traffic) | $0–3 (covered by always-free tier most months) |
| Cloud SQL (1 shared-core instance + 10GB SSD + backups) | ~$10–15 — **this is the main fixed cost** |
| Firebase Hosting (Blaze, 2 sites, low traffic) | $0 (under free thresholds) |
| Artifact Registry storage | <$1 |
| Secret Manager | $0 (free tier covers a handful of secrets/accesses) |
| Domain | ~$10–15/**year** (not monthly) |
| **Total** | **roughly $11–19/mo** + yearly domain |

This sits right at the edge of the stated "low" budget band, and Cloud SQL is the lever if it needs to come down further (e.g., pause/delete the staging instance data between test cycles, or revisit self-hosting MySQL in a small container later).

---

## 9. Rollout plan (phased, so we can implement incrementally)

Ordered so that **CI (build pipeline) comes first** — it needs no GCP account at all — then **infra bootstrap**, then **CD (deploy pipeline)**, then **hosting (Firebase + domain)**. Each phase below is self-contained: if we stop and come back later, the "Status" line + "Definition of done" tell us exactly where we left off and what's left.

> **How to use this section when resuming work:** find the first phase whose Status is not `✅ Done`, re-read its "Prerequisites" to confirm nothing upstream changed, then follow "Steps".

### Quick status tracker

| Phase | What | Who | Status |
|---|---|---|---|
| 1 | Backend code prep: `Dockerfile`, `.dockerignore`, `/health` | 🤖 [ME] | ✅ Done |
| 2 | CI only (build + typecheck, no deploy) for both repos | 🤖 [ME] | 🟨 In progress — both CI workflows pass |
| 3 | GCP project & infra bootstrap (billing, APIs, Cloud SQL, Secret Manager, WIF) | 🧑 [YOU] + 🤖 [ME] | 🟨 In progress |
| 4 | CD: backend → Cloud Run staging | 🤖 [ME] | ✅ Done |
| 5 | CD: backend → Cloud Run production | 🤖 [ME] | 🟨 First deploy and health check passed; login and rollback unverified |
| 6 | Frontend hosting (Firebase, 2 sites, rewrites) | 🤖 [ME] + 🧑 [YOU] (Blaze plan) | ✅ Both sites deployed and working (user-confirmed) |
| 7 | Domain & DNS | 🧑 [YOU] + 🤖 [ME] | ⬜ Not started |
| 8 | Observability, budget alert, smoke tests | 🤖 [ME] + 🧑 [YOU] (confirm alert email) | ⬜ Not started |

Update the Status column (⬜ Not started / 🟨 In progress / ✅ Done) as phases complete, so this table always reflects reality.

---

### Phase 1 — Backend code prep (Dockerfile, health endpoint)
**Status:** ✅ Done
**Goal:** Make the API buildable/runnable as a container, independent of any cloud account.
**Prerequisites:** None — can start immediately.

> Implemented: `Dockerfile`, `.dockerignore`, and `GET /health` (in `src/index.ts`) added. It was first `/healthz`, but Cloud Run reserves paths ending in "z" and returns a Google 404 for them, so it was renamed. The Docker image build and container liveness check passed in [backend CI](https://github.com/charbelbejjani/generatorsPosAPI/actions/runs/46739178665).

**Steps:**
1. Add `Dockerfile` at the repo root (`generatorsPosAPI/Dockerfile`), multi-stage as described in §3.1:
   - Stage `builder` (`node:20-alpine`): `npm ci`, `npx prisma generate`, `npm run build`.
   - Stage `runtime` (`node:20-alpine`): `npm ci --omit=dev`, copy `dist/`, `prisma/`, `package.json`, regenerate/copy Prisma client, run as non-root user, `EXPOSE 8080`, `CMD ["node", "dist/index.js"]`.
2. Add `.dockerignore` excluding `node_modules`, `dist`, `.env*`, `bruno*`, `.git`.
3. Add `GET /health` route to the Express app (simple `200 ok` / `{status:"ok"}`, no auth, no DB dependency so it reflects process liveness).
4. Confirm `src/index.ts` listens on `process.env.PORT` (already does — just don't hardcode `4000` in the container path).

**Files touched:** `Dockerfile` (new), `.dockerignore` (new), `src/index.ts` or a new route file for `/health`.

**Commands to verify locally:**
```powershell
docker build -t pos-api:local .
docker run --rm -p 8080:8080 -e PORT=8080 -e DATABASE_URL="<local-or-dummy>" pos-api:local
curl http://localhost:8080/health
```

**Definition of done:** image builds without errors; container starts and `/health` returns `200`.

---

### Phase 2 — CI only (build + typecheck, no deploy)
**Status:** 🟨 In progress
**Goal:** Catch build/type errors on every PR with zero cloud dependency — the cheapest, fastest win and a prerequisite for trusting later CD stages.
**Prerequisites:** Phase 1 implementation available. Its container build and liveness check can be verified by this workflow.

> Both PR workflows passed: [backend CI](https://github.com/charbelbejjani/generatorsPosAPI/actions/runs/46739178665) and [frontend CI](https://github.com/charbelbejjani/generatorsPos/actions/runs/46737345358). The backend deliberate type-error check passed (PR #7 failed `tsc` as expected, then was removed). Required branch-protection checks are deferred (optional).

**Steps:**
1. `generatorsPosAPI/.github/workflows/ci.yml`:
   - Trigger: `pull_request` (and optionally `push` to `develop`/`main` for visibility).
   - Jobs: `npm ci` → `npx prisma generate` → `npx tsc --noEmit` → `npx prisma validate` → Docker build and `/health` container smoke test (no image push).
2. `generatorsPos/.github/workflows/ci.yml`:
   - Trigger: `pull_request`.
   - Jobs: `npm ci` → `npx tsc --noEmit` → `npm run build` (CRA build, default/dummy env values). Node 22 satisfies the installed Cypress package's engine requirement; its binary download is skipped because this workflow does not run Cypress.
3. Make both workflows required status checks on the default branch (repo Settings → Branches → branch protection), once stable.

**Files touched:** `generatorsPosAPI/.github/workflows/ci.yml` (new), `generatorsPos/.github/workflows/ci.yml` (new).

**Definition of done:** opening a PR in either repo triggers the workflow and shows pass/fail in the PR checks; a deliberate type error fails the check.

---

### Phase 3 — GCP project & infra bootstrap
**Status:** 🟨 In progress
**Goal:** Stand up the cloud resources that Phases 4–7 deploy into.
**Prerequisites:** Region and project layout confirmed; remaining Phase 2 verification is independent.

> User confirmed: project created, billing linked, monthly budget alert saved, Cloud Run, Cloud SQL Admin, Artifact Registry, Secret Manager, IAM, IAM Service Account Credentials, and Security Token Service APIs enabled, and the `pos-images` Artifact Registry repository created. Region: `europe-west1`. One project and one shared Cloud SQL instance for staging and production were selected.

**Progress checkpoint (where we stopped):**
| Step | State |
|---|---|
| 1. Project + billing | ✅ Done (project ID `bejjanypos`) |
| 2. Budget alert ($15/month, alerts only, no spending cap) | ✅ Done |
| 3. APIs enabled | ✅ Done |
| 4. Artifact Registry repo `pos-images` (`europe-west1`) | ✅ Done |
| 5a. Cloud SQL instance | ✅ Created: `pos-mysql-1`, connection name `bejjanypos:europe-west1:pos-mysql-1`. Shared core 1 vCPU, 10 GB SSD, single zone, estimate ≈ $0.01/hour. |
| 5b. Databases `pos_staging`, `pos_prod` | ✅ Done (both loaded; see 5e) |
| 5c. DB users `pos_staging_user`, `pos_prod_user` + per-database grants | ✅ Done. Both users hold only `SELECT, INSERT, UPDATE, DELETE` on their own database (grants verified with `SHOW GRANTS`). |
| 5d. Temporary admin user `pos_admin` | 🟨 Exists (has `cloudsqlsuperuser`). Used for Cloud SQL Studio, Cloud Shell loads and Navicat. Delete it once both databases are ready. |
| 5e. Schema and data load | 🟨 `pos_staging` loaded from `backup-20122026155210.sql`. On 2026-12-22, Cloud SQL import loaded `backup-22122026192628.sql` into `pos_prod`; a second successful import applied consolidated auth, collection, and pages/sections updates. The temporary import bucket was deleted. Screenshots confirm `refresh_tokens`, `last_login`, and pages 28–31; the user confirmed matching source and production counts for clients, payments_details, and users. Verify production login before use. The optional token-cleanup event was not created. Runtime users can't create tables and the repo has no `prisma/migrations` folder, so schema changes require an administrative user. |
| 5f. Extra manual `ALTER`/`CREATE` scripts (collection columns, `client_schedule_aadad`, `sch_current`, index, `pd_paid_currency`) | ✅ Verified on `pos_staging` and the relevant columns and index confirmed on `pos_prod`. The user selected November 2026 (schedule 119) as current and confirmed it is the only current production schedule. |
| 5g. Admin access from a PC (Navicat) | Option documented: add the PC's public IP as an Authorized network on `pos-mysql-1` (`/32`, never `0.0.0.0/0`) and connect to the public IP, port 3306, as `pos_admin`. Remove the entry when not needed. Connection is not encrypted by default; Cloud SQL Auth Proxy is the safer later option. |
| 6. Secret Manager: `db-url-staging`, `db-url-prod`, `jwt-secret-staging`, `jwt-secret-prod` | ✅ Done (user-confirmed; values never shared). DB URLs use the Cloud SQL socket format `?socket=/cloudsql/bejjanypos:europe-west1:pos-mysql-1`. |
| 7. Workload Identity Federation | ✅ Done. Pool `github-pool`, provider `github-provider`, trusting only `charbelbejjani/generatorsPosAPI`. |
| 8. Service accounts | ✅ Done. `gh-deploy-staging` (usable from branch `develop` only) and `gh-deploy-prod` (branch `main` only), with `run.developer` (project-wide for now), `artifactregistry.writer` on `pos-images`, and `serviceAccountUser` on its own runtime account. Runtime accounts `pos-api-staging-run` / `pos-api-prod-run` read only their own secrets and have `cloudsql.client`. |
| 9. GitHub environments/secrets (`staging`, `production`; `WIF_SERVICE_ACCOUNT` per environment; `WIF_PROVIDER` repo secret) | 🟨 On 2026-12-22, the `production` environment and `WIF_SERVICE_ACCOUNT` environment secret and `WIF_PROVIDER` repository secret were confirmed present. There is no required reviewer; the user chose not to require one. Secret values were not verified. |
| WIF check workflow | ✅ Passed for staging: [run](https://github.com/charbelbejjani/generatorsPosAPI/actions/runs/46965876239). The temporary workflow was removed; the staging deploy workflow now exercises the same login. Prod account not yet tested (verify in Phase 5). |
| Remaining for Phase 3 | 🟨 Done: the manual SQL from 5f was confirmed present on `pos_staging` (no `ALTER` needed), and the temporary authorized network was removed (staging still works, user-confirmed). Left: optionally confirm Cloud SQL via Cloud SQL Auth Proxy, and later delete `pos_admin`. The Artifact Registry cleanup policy (keep the 10 most recent versions, delete the rest) is active on `pos-images`. |

Notes for resuming:
- A first instance was created by mistake in `europe-west10` (Berlin, about 50% pricier) and deleted; confirm in the console that only `pos-mysql-1` remains.
- DB user passwords have not been created or shared here; they go in a password manager and then Secret Manager, never in the repo.
- Cloud SQL root and user passwords must not be pasted into chat.
- Cloud SQL's console cannot scope a user to one database, so the grants are applied with SQL (`GRANT ... ON pos_staging.*`).
- Still unverified: whether the Cloud SQL instance has automated backups on, and that the Berlin deletion finished.

**Steps:**
1. 🧑 Create GCP project, link a billing account.
2. 🧑 Set a Billing budget alert (e.g. $10/$20) — do this before anything else is deployed.
3. 🧑/🤖 Enable APIs: Cloud Run, Cloud SQL Admin, Artifact Registry, Secret Manager, IAM Credentials (for WIF).
4. 🧑/🤖 Create Artifact Registry repo: `europe-west1-docker.pkg.dev/<PROJECT_ID>/pos-images/api` (region per §10 decision).
5. 🧑/🤖 Provision Cloud SQL for MySQL 8 (shared-core tier, single zone), then create 2 logical databases (`pos_staging`, `pos_prod`) each with its own MySQL user/grants scoped to its own schema.
6. 🤖 Store `DATABASE_URL` (staging + prod) and `JWT_SECRET` (staging + prod) in Secret Manager.
7. 🧑 Run one-time Workload Identity Federation setup (pool + provider trusting this GitHub repo) — needs project-owner permissions; 🤖 provides the exact `gcloud` command script.
8. 🧑/🤖 Create 2 deploy service accounts with least-privilege roles per §4.4 table (`gh-deploy-staging`, `gh-deploy-prod`), bound only to their own environment's resources/secrets.
9. 🤖 Add `WIF_PROVIDER`, `WIF_SERVICE_ACCOUNT` (per env) as GitHub Actions secrets/environment secrets.

**Definition of done:** `gcloud auth` via WIF succeeds from a throwaway GitHub Actions run (e.g. `gcloud projects describe`); Cloud SQL reachable via Cloud SQL Auth Proxy from a local test; secrets readable by the respective service account only.

---

### Phase 4 — CD: backend → Cloud Run (staging)
**Status:** ✅ Done. A push to `develop` builds, deploys `pos-api-staging` and passes the `/health` smoke test: [run #3](https://github.com/charbelbejjani/generatorsPosAPI/actions/runs/46974878494) (the staging database schema and data are loaded separately, see Phase 3).
**Goal:** Push-to-`develop` automatically ships a working API to staging.
**Prerequisites:** Phases 1–3 done (the data load into `pos_staging` can finish in parallel).

> Implemented in `.github/workflows/deploy-staging.yml`: reuses `ci.yml` (now also `workflow_call`), then builds and pushes the image tagged with the commit SHA (and `staging-latest`; provenance record disabled so each push creates one image instead of three registry entries), deploys `pos-api-staging` (runtime account `pos-api-staging-run`, secrets from Secret Manager, Cloud SQL attached, 0–2 instances) and curls `/health`. The temporary `wif-check.yml` was removed. The `migrate` job is intentionally skipped: schema changes are manual SQL applied by an admin (the app's DB users can't run DDL and there is no `prisma/migrations` folder).
> **Lesson learned:** the health path was first `/healthz`, which Cloud Run reserves (paths ending in "z"): the smoke test got a Google 404 before reaching the container. Renamed to `/health` (PR #4).
> **Make the service public (one-time, owner):** the deploy account can't change public access (`run.developer` lacks `run.services.setIamPolicy`), so until this is run the smoke test returns 403: `gcloud run services add-iam-policy-binding pos-api-staging --region=europe-west1 --member=allUsers --role=roles/run.invoker`. Done for staging. The same one-time step will be needed for `pos-api-prod` in Phase 5.
> **Merged:** `ci/image-tags` (adds the `staging-latest` tag and `provenance: false`) is in `develop`.
> `CLIENT_ORIGIN` is not set for staging, so CORS defaults to `*` until the frontend domain is known.
> Branch flow in use: feature branch → PR into `develop` (deploys staging). `develop` was aligned with `main` after PR #1.

**Steps:**
1. Extend (or add) `generatorsPosAPI/.github/workflows/deploy.yml`, triggered on push to `develop`:
   - `build-test` job (reuse Phase 2 CI job).
   - `docker-build-push`: Buildx build, tag `:${{ github.sha }}`, push to Artifact Registry.
   - `migrate`: start Cloud SQL Auth Proxy in the runner (authenticated via WIF), run `npx prisma migrate deploy` against `pos_staging`.
   - `deploy`: `google-github-actions/deploy-cloudrun` → `pos-api-staging`, passing the new image SHA tag, `--set-secrets` for `DATABASE_URL`/`JWT_SECRET`, `--add-cloudsql-instances`.
   - `smoke-test`: `curl` the deployed `/health`.
2. Confirm migration failure blocks deploy (job ordering, not parallel).

**Definition of done:** a push to `develop` results in a new Cloud Run revision on `pos-api-staging` serving the latest code, visible via `curl https://<staging-url>/health`.

---

### Phase 5 — CD: backend → Cloud Run (production)
**Status:** 🟨 First deployment passed: [production run](https://github.com/charbelbejjani/generatorsPosAPI/actions/runs/51160393742) deployed `pos-api-prod` and passed `/health` on 2026-12-22. The production database URL and credential were corrected; a read-only diagnostic confirmed a connection to `pos_prod`, and the user confirmed the production app works. Rollback remains untested.
**Goal:** Same pipeline, but to prod; the user chose not to require a reviewer.
**Prerequisites:** Phase 4 proven stable on staging.

The production workflow runs CI before the `production` environment job and deploys `pos-api-prod` using production secrets and the production runtime account. It uses a separate `api-prod` Artifact Registry package, so staging builds do not consume production's ten-version retention. The service was made public during its first deploy. The `production` environment has no required reviewer, by user choice, so pushes to `main` deploy without manual approval. Retention can still remove older production rollback images, so confirm the intended SHA is available before rolling back.

**Steps:**
1. Use the existing GitHub **Environment** named `production` (no required reviewers by user choice).
2. Deploy using the workflow targeting `pos-api-prod` / `pos_prod`, triggered on push to `main` and using `environment: production`.
3. Confirm rollback plan: redeploy a previous image SHA tag via `deploy-cloudrun` if a release is bad.

**Definition of done:** a push to `main` deploys to `pos-api-prod` after CI passes; rollback to a previous SHA tested at least once.

---

### Phase 6 — Frontend hosting (Firebase)
**Status:** ✅ Staging and production work (user-confirmed). The production frontend deployed successfully on 2026-12-22: [production run](https://github.com/charbelbejjani/generatorsPos/actions/runs/51176821348). The site loads, and Cloud Run logs confirm its API rewrite reaches `pos-api-prod`.
**Goal:** Serve the React build as static hosting with `/api/**` rewritten to the matching Cloud Run service — single origin, no CORS.
**Prerequisites:** Phase 4 (staging API) done so rewrites have something to point at; Phase 5 for the prod rewrite target.

**What was built (staging):**
- Firebase project is `bejjanypos` (display name BejjanyPOS). A stray second project `bejjanypos-10c17` was created by mistake and is unused (safe to delete).
- Hosting sites in `bejjanypos`: `pos-app-staging` (https://pos-app-staging.web.app) and `bejjany-pos-prod` (`pos-app-prod` was taken globally). `.firebaserc` maps targets `staging` and `prod` to them; `firebase.json` rewrites `/api/**` to `pos-api-staging` / `pos-api-prod` (europe-west1), with an SPA fallback.
- `generatorsPos/src/api/apiClient.ts` uses `??`, so an empty `REACT_APP_API_BASE_URL` gives relative `/api` calls.
- `generatorsPos/.github/workflows/deploy.yml` (push to `develop`): `tsc`, CRA build, deploy `hosting:staging` with `firebase-tools`, then smoke tests. It authenticates with a **separate** WIF pool/provider for the FE repo, `github-pool-fe` / `github-provider-fe` (trusts only `charbelbejjani/generatorsPos`), and service account `gh-deploy-fe-staging` (roles: `firebasehosting.admin`, `run.viewer`, `serviceusage.serviceUsageConsumer`, `serviceusage.apiKeysViewer`; usable only from branch `develop`). A separate pool was used because the API's staging account is bound by branch only, so sharing the pool would have let the FE repo impersonate it. FE repo secrets: `WIF_PROVIDER`, `WIF_SERVICE_ACCOUNT`.
- Production: the `main`-triggered workflow targets `hosting:prod` and uses `gh-deploy-fe-prod`, created with the staging deploy account's equivalent roles and a WIF binding restricted to the frontend repo's `main` branch. It hard-codes the non-secret production service account email to avoid using the staging account's repository secret. PR preview channels are optional.

**Steps:**
1. 🧑 Link the GCP project to Firebase, upgrade to Blaze plan. ✅
2. 🤖 Add `firebase.json` with 2 Hosting sites and rewrites of `/api/**` → `pos-api-staging` / `pos-api-prod`. ✅
3. 🤖 Add frontend deploy workflows. ✅ Staging and production deployments passed and both sites work (user-confirmed).
4. 🤖 (Optional) enable PR preview channels via the same action for visual review before merge.

**Definition of done:** both Firebase sites load and their API calls (relative `/api/...`) succeed against the corresponding staging or production service.

---

### Phase 7 — Domain & DNS
**Status:** ⬜ Not started
**Goal:** Serve the app on a real domain instead of the default Firebase URLs.
**Prerequisites:** Phase 6 done.

**Steps:**
1. 🧑 Buy domain (e.g. Cloudflare Registrar).
2. 🧑 Add the domain in Firebase Hosting console for both sites (`app.yourdomain.com` → prod, `staging.yourdomain.com` → staging).
3. 🧑 Add the DNS verification + A/AAAA/CNAME records Firebase provides, at the registrar/DNS provider.
4. Wait for Firebase-managed SSL certificate to issue (automatic, no action needed once DNS propagates).

**Definition of done:** `https://app.yourdomain.com` and `https://staging.yourdomain.com` both load over valid HTTPS and hit the correct Cloud Run backend.

---

### Phase 8 — Observability, budget & smoke tests
**Status:** ⬜ Not started
**Goal:** Know immediately if something breaks or costs spike, without manual polling.
**Prerequisites:** Phases 3–7 done (needs real URLs/resources to monitor).

**Steps:**
1. 🤖 Cloud Monitoring uptime check on `/health` for both staging and prod Cloud Run URLs and the public domain(s); email alert on failure.
2. 🧑 Confirm the budget alert email (set in Phase 3) actually arrives — send a test if GCP supports it, otherwise verify config only.
3. 🤖 Wire the existing Cypress `login.cy.ts` (or equivalent) into the staging deploy workflow as a post-deploy smoke test (staging only, never prod).
4. 🤖 Document the secrets-rotation procedure (new Secret Manager version + redeploy) inline in this doc or a short runbook.

**Definition of done:** an uptime check alert fires in a deliberate test (e.g. temporarily scale staging service to 0 min/max and force an outage, then revert); Cypress smoke test runs and reports in the staging workflow logs.

---

## 10. Decisions and open items
1. GCP **region**: `europe-west1` (confirmed).
2. **Project and database layout**: one project and one shared Cloud SQL instance for staging and production (confirmed).
3. **CI/test debt**: backend automated tests and the optional branch-protection checks remain to be addressed.
4. **API address**: the API is served under the app's domain (`https://app.yourdomain.com/api/...`, `https://staging.yourdomain.com/api/...`) through the Firebase Hosting `/api/**` rewrite to Cloud Run (Phase 6). The `run.app` URL is used only for testing, with one exception: the SMS send request calls it directly (with CORS) because Hosting times out after 60 seconds. A separate `api.` subdomain would need a Cloud Run domain mapping (limited feature) or a load balancer (~$18/month, over budget). Firebase Hosting strips cookies except `__session`; the API uses the `Authorization` header (JWT), to be verified in Phase 6.
5. **Image tags and registry**: repository `pos-images` uses separate packages `api` for staging and `api-prod` for production. Cloud Run deploys immutable commit-SHA tags; `staging-latest` and `production-latest` identify the latest builds. The cleanup policy keeps the 10 most recent versions per package; older rollback images may be removed.
6. **Pending verification**: production deploy account (`gh-deploy-prod`) is untested until Phase 5; Domain (Phase 7) not purchased yet.
