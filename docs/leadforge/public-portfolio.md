# Optional Render deployment for LeadForge AI

The card-free portfolio uses [Vercel Hobby and Supabase Free](vercel-portfolio.md). Follow this guide if you already have a Render account that supports Free services.

LeadForge AI is developed by Umar Abdullah. Each visitor gets a private **Demo Agency** workspace seeded with fictional CRM data. The demo uses sample AI, sample embeddings, and simulated delivery. Google connections are disabled. Its resources are separate from local development and the stability soak.

Use **Vercel Hobby** for the React build, **Supabase Free** for PostgreSQL, Auth, pgvector, and private Storage, and **Render Free** for a single web service and one Key Value instance. The target is $0. Use the assigned `vercel.app` and `onrender.com` URLs. Render documents free deployments without payment, but account verification can still vary. If a dashboard requires a payment card, stop before proceeding. Keep all three accounts on their free plans. [Vercel Hobby](https://vercel.com/docs/plans/hobby) ? [Supabase Free](https://supabase.com/pricing) ? [Render first deploy](https://render.com/docs/your-first-deploy)

Choose the Vercel project name and its production hostname first. Set up Supabase and Render, then deploy the frontend with the Render URL. Use the exact production origin in Supabase and Render. [Vercel setup](#vercel)

## Supabase

Create a separate project in a **Free** organization. If available, choose Singapore to match Render. In **Authentication → Providers**, enable the Email provider and turn off new-user signups and anonymous sign-ins. Leave Google and other external identity providers disabled. Under **Authentication → URL Configuration**, set **Site URL** to the planned Vercel production origin. The public entry uses a server-created, preconfirmed synthetic account and issues a session through Supabase Auth. No SMTP service is needed.

In **Project Settings → API Keys**, copy the publishable key and create server-side secret keys for the public demo's Auth and Storage calls. Keep `leadforge` out of the Data API exposed schemas. In **Storage**, create a private bucket named `leadforge-knowledge` with an 8 MiB file limit, or allow the worker to create it on its first write. Do not add public Storage policies. From **Connect**, copy the Shared Session pooler host and certificate for TLS verification. Use port 5432, the same project ref for all roles, and no `sslmode` query string when providing the CA. The application applies `SET LOCAL ROLE authenticated` inside workspace transactions. [Supabase Auth settings](https://supabase.com/docs/guides/auth/general-configuration) · [Supabase database connections](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys) · [Storage permissions](https://supabase.com/docs/guides/storage/security/access-control)

From the portfolio source root, prepare the operator settings. Generate a different value for each database password and for the shared runtime rate-limit secret.

```powershell
npm.cmd ci --include=dev
Copy-Item deploy/render/operator.env.example .env.hosted-demo
node -e "for (let i=0;i<4;i++) console.log(require('node:crypto').randomBytes(32).toString('hex'))"
[Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path './supabase-ca.crt')))
```

Fill in `DEMO_PROJECT_REF`, `DEMO_ADMIN_DATABASE_URL`, `DEMO_DB_CA_BASE64`, `DEMO_API_DB_PASSWORD`, `DEMO_WORKER_DB_PASSWORD`, and `DEMO_PROVISIONER_DB_PASSWORD` in the ignored operator file. Then run `npm.cmd run demo:setup` from the repository root. This applies the checked-in migrations through `015_ai_job_retries.sql`, enables pgvector via `006_knowledge_retrieval.sql`, and installs the three restricted runtime roles. Run the setup command again when a release adds migrations. Keep the administrative PostgreSQL URL and password on the operator machine. The API seeds each visitor from `docs/leadforge/fixtures/demo-workspace.json` and queues `demo-agency-services.md` for the worker. Use `db:seed` for the local Docker stack only. [Supabase pgvector](https://supabase.com/docs/guides/database/extensions/pgvector)

## Render Free

In **New ? Blueprint**, connect the portfolio GitHub repository and use `render.yaml` from the repository root. Review the plan before applying. It should create **one Free Web Service** named `leadforge-portfolio-web` and **one Free Key Value** named `leadforge-portfolio-queue`, both in Singapore. Enter the prompted secrets from the table below. The Blueprint disables automatic app deploys and preview environments. If you prefer manual setup, create the Key Value instance first and apply these exact web settings. [Blueprint reference](https://render.com/docs/blueprint-spec) ? [Free compute plans](https://render.com/docs/compute-plans)

| Dashboard field | Value |
| --- | --- |
| Workspace and compute | Hobby workspace, Free for both resources |
| Web runtime | Node. `NODE_VERSION=24.16.0` |
| Root directory | Repository root, leave the field blank |
| Build command | `npm ci --include=dev && npm run build:portfolio` |
| Start command | `node scripts/start-portfolio.mjs` |
| Health check path | `/api/v1/health/ready` |
| HTTP binding | `0.0.0.0` on Render's `PORT` |
| Auto-deploy | Off |
| Key Value | Free, same region as web, `noeviction`, persistence off, no external IP allowlist |

The build compiles Express and the worker ahead of time. The supervisor starts them as separate Node processes inside the web service. It gives each process only its respective database login, passes shutdown signals to both, and exits if either unexpectedly stops. In this profile each child has a 160 MiB V8 old-space limit, the AI queue worker runs one job at a time, and completed and failed BullMQ entries have bounded retention. PostgreSQL retains the job record, result and audit history. [Render deploy and shutdown behavior](https://render.com/docs/deploys#graceful-shutdown)

| Environment variable | Value |
| --- | --- |
| `LEADFORGE_API_DATABASE_URL` | `postgresql://lf_demo_api.PROJECT_REF:API_DB_PASSWORD@POOLER_HOST:5432/postgres` |
| `LEADFORGE_WORKER_DATABASE_URL` | `postgresql://lf_demo_worker.PROJECT_REF:WORKER_DB_PASSWORD@POOLER_HOST:5432/postgres` |
| `DEMO_PROVISIONER_DATABASE_URL` | `postgresql://lf_demo_provisioner.PROJECT_REF:PROVISIONER_DB_PASSWORD@POOLER_HOST:5432/postgres` |
| `DATABASE_CA_BASE64` | Base64-encoded Supabase CA file |
| `APP_ORIGIN` | Exact Vercel HTTPS production origin, without a trailing slash |
| `SUPABASE_URL` | `https://PROJECT_REF.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Dedicated project publishable key |
| `SUPABASE_DEMO_AUTH_KEY`, `SUPABASE_STORAGE_SERVICE_KEY` | Private Supabase keys for Admin Auth and Storage |
| `DEMO_RATE_SECRET` | Private 64-character hexadecimal value |
| `REDIS_URL` | Free Key Value **Internal URL** from **Connect**. The Blueprint injects it. |
| `NODE_ENV`, `HOSTED_DEMO`, `PUBLIC_DEMO`, `LOCAL_DEMO`, `SERVE_WEB` | `production`, `true`, `true`, `false`, `false` |
| `AI_PROVIDER`, `EMBEDDING_PROVIDER` | `sample` for both |
| `GOOGLE_LIVE_OUTREACH`, `GOOGLE_LIVE_INVITES` | `false` for both. Leave Google and live AI credentials unset. |
| `DEMO_TTL_MINUTES`, `DEMO_PER_IP_HOUR`, `DEMO_MAX_WORKSPACES` | `120`, `5`, `8`. The project also limits admission to 20 starts in five minutes. |
| `DEMO_TRUST_PROXY_HOPS` | `1` on Render. Verify with separate client addresses and a caller-supplied forwarding header before sharing. |

See the [environment template](../../deploy/render/runtime.env.example). Keep credentials in Render and the ignored operator file. The API populates each new workspace and queues indexing of the synthetic service guide. No shared visitor login or additional hosted seed command is needed.

### Sleep, restart, and capacity

- After 15 minutes without incoming traffic, Render can stop the service. The next genuine visitor request starts both processes. Render estimates about one minute for a cold start. The Vercel page shows a connection message and retries its initial read for that visit. No heartbeat or scheduled wake-up is configured. PostgreSQL-backed jobs, retries, reminders, and physical expiry cleanup wait until the service runs again. Expired workspaces are denied access based on their stored expiry time. [Render free-tier behavior](https://render.com/docs/free)
- Free Key Value has 25 MB and 50 connections, and its data is lost on restart. The transactional PostgreSQL outbox remains authoritative. The dispatcher restores unfinished jobs missing from Key Value once their dispatch and job timestamps are at least about two minutes old. Terminal job records and outputs remain in PostgreSQL. Document indexing, workflow automation, and cleanup have their existing database-backed recovery. [Render compute limits](https://render.com/docs/compute-plans) ? [Key Value](https://render.com/docs/key-value)
- Free Web Service capacity is 512 MB and 0.1 CPU. Render grants 750 shared Free web instance hours per workspace per month, with separate build and bandwidth quotas. Check **Metrics** after deployment for memory, restarts, and Key Value usage. Small PDFs can take longer with the CPU limit. Supabase may pause a Free project after about a week of low activity. Restore it from the Supabase dashboard before a planned demo. [Render Free quotas](https://render.com/docs/free) ? [Supabase pausing](https://supabase.com/docs/guides/platform/free-project-pausing)

### Vercel Queues alternative

Consider this if Render blocks account setup or the demo needs jobs to run without visitors. Vercel Queues is in beta and includes the first million queue API operations on Hobby, subject to separate Functions limits. A migration would replace BullMQ dispatch with an idempotent publish from the PostgreSQL outbox, move job handlers into bounded Functions, and add scheduled reconciliation and cleanup. The newer Vercel Schedules beta has a 15-minute minimum cron interval and 15-minute jitter on Hobby. This path needs a separate implementation and verification. [Vercel Queues](https://vercel.com/docs/queues) ? [Queues limits](https://vercel.com/docs/queues/pricing) ? [Schedules limits](https://vercel.com/docs/schedules/limits)

## Vercel

Import the portfolio GitHub repository into a personal Hobby account. Set **Framework Preset → Vite**, **Root Directory → repository root**, and **Node.js Version → 24.x**. The repository `vercel.json` sets installation to `npm ci --include=dev`, build to `npm run build`, and output to `apps/web/dist`. The rewrite serves the SPA for direct routes such as `/pipeline`. The frontend requires no production startup command. Make sure the production URL is publicly accessible to a signed-out visitor. [Repository Vercel configuration](../../vercel.json) · [Vercel project settings](https://vercel.com/docs/project-configuration/project-settings) · [Vercel Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)

Under **Settings → Environment Variables**, set **Production** `VITE_API_ORIGIN` to the backend's HTTPS origin, without a path. Build again after changing it. The frontend gets the Supabase URL and publishable key from the API's configuration endpoint. Install only the public API origin on Vercel. The API accepts the one Vercel origin configured in `APP_ORIGIN`. Preview domains need their own separately configured API and origin. [Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite) · [Vercel environment variables](https://vercel.com/docs/environment-variables)

## Release checks

1. Verify `https://<your-service>.onrender.com/api/v1/health/ready` returns `200` once warm. Check Render logs for `api_started` and `worker_started`.
2. Open the Vercel `/pipeline` URL in two independent browser sessions. Try **Explore interactive demo** in both. Verify the report totals, sample qualification, draft approval and simulated delivery, opt-out blocking, RAG citations, automation, and isolation. Compare the results with the [sales walkthrough](../../README.md#replay-the-sales-journey).
3. Verify the admission limits using separate connections and a caller-supplied forwarding header. Use a disposable workspace and controlled restart to verify one result after recovery. After a natural idle interval, open the demo again and observe actual startup. Use in-dashboard metrics for memory, Key Value and quota usage.
4. Verify expiry denies access before physical cleanup. After the service is next running, cleanup should remove the synthetic workspace, identity and private files. Keep the stability soak as a separate release gate.

### Repeat the constrained local rehearsal

Use Docker with Linux containers and cgroup v2, Node 24, and Playwright Chromium. This runs against disposable PostgreSQL, Supabase Auth and private Storage, an in-memory Redis instance capped at 25 MiB, and the supervisor in a container capped at 512 MiB and 0.1 CPU. The backend Dockerfile is shared with the existing Oracle example. Render builds natively using the commands above.

```bash
npm ci --include=dev
npx playwright install chromium
npm run build
docker build -f deploy/oracle/Dockerfile -t leadforge-portfolio-runtime:render-test .
npm run test:render-free
```

The test prints cgroup memory, checks two browser sessions and the full CRM journey, stops the service with a queued job, then force-stops an active job and restarts the empty queue. Both jobs must recover from stored state with exactly one result each. See the [verification report](verification.md) for measured results.
