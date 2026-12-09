# LeadForge AI public portfolio

LeadForge AI is developed by Umar Abdullah. The public entry opens a private, fictional **Demo Agency** workspace per visitor. Use a dedicated Supabase project and a dedicated Redis instance for the release. The existing local database and stability soak run independently.

The selected deployment serves the frontend on Vercel and runs Express, the persistent worker, and Redis on one Oracle Always Free VM. Use the [Oracle VM setup](oracle-vm.md) with the shared Supabase and Vercel instructions below. Choose the intended Vercel origin first and set up the backend before building the frontend. Share the portfolio URL after the hosted release checks pass.

## Supabase

After approval to provision, create a separate Supabase project. In **Authentication → Providers**, enable the Email provider and turn off new-user signups and anonymous sign-ins. Leave Google and other external identity providers disabled. Under **Authentication → URL Configuration**, set **Site URL** to the planned Vercel production origin. The public entry uses a server-created, preconfirmed synthetic account and issues a session through Supabase Auth. No SMTP service is needed.

In **Project Settings → API Keys**, copy the publishable key and create server-side secret keys for the public demo's Auth and Storage calls. Keep `leadforge` out of the Data API exposed schemas. In **Storage**, create a private bucket named `leadforge-knowledge` with an 8 MiB file limit, or allow the worker to create it on its first write. Do not add public Storage policies. From **Connect**, copy the Shared Session pooler host and certificate for TLS verification. Use port 5432, the same project ref for all roles, and no `sslmode` query string when providing the CA. The application applies `SET LOCAL ROLE authenticated` inside workspace transactions. [Supabase Auth settings](https://supabase.com/docs/guides/auth/general-configuration) · [Supabase database connections](https://supabase.com/docs/guides/database/connecting-to-postgres) · [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys) · [Storage permissions](https://supabase.com/docs/guides/storage/security/access-control)

From the portfolio source root, prepare the operator settings. Generate a different value for each database password and for the shared runtime rate-limit secret.

```powershell
npm.cmd ci --include=dev
Copy-Item deploy/render/operator.env.example .env.hosted-demo
node -e "for (let i=0;i<4;i++) console.log(require('node:crypto').randomBytes(32).toString('hex'))"
[Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path './supabase-ca.crt')))
```

Fill in `DEMO_PROJECT_REF`, `DEMO_ADMIN_DATABASE_URL`, `DEMO_DB_CA_BASE64`, `DEMO_API_DB_PASSWORD`, `DEMO_WORKER_DB_PASSWORD`, and `DEMO_PROVISIONER_DB_PASSWORD` in the ignored operator file. Then run `npm.cmd run demo:setup` from the repository root. This applies the checked-in migrations through `015_ai_job_retries.sql`, enables pgvector via `006_knowledge_retrieval.sql`, and installs the three restricted runtime roles. Run the setup command again when a release adds migrations. Keep the administrative PostgreSQL URL and password on the operator machine. The API seeds each visitor from `docs/leadforge/fixtures/demo-workspace.json` and queues `demo-agency-services.md` for the worker. Use `db:seed` for the local Docker stack only. [Supabase pgvector](https://supabase.com/docs/guides/database/extensions/pgvector)

## Render alternative

Choose the custom path `deploy/render/public-portfolio.yaml` under **New → Blueprint** after approval, or use it as the reference for manual setup. The default root `render.yaml` configures invite-only reviewer mode. For manual setup, create a Node **Web Service** and a Node **Background Worker** with names `leadforge-portfolio-api` and `leadforge-portfolio-worker`, or use available names. Place both in the same region as the queue. Leave **Root Directory** blank and set **Build Command** to `npm ci --include=dev && npm run typecheck` on both services. Set **Auto-Deploy** to **Off**. Copy the API's assigned HTTPS URL for the Vercel build. [Render Blueprints](https://render.com/docs/blueprint-spec) · [Render background workers](https://render.com/docs/background-workers)

| Dashboard field | Express API | Background worker |
| --- | --- | --- |
| Runtime / Node | Node 24.16.0 via `NODE_VERSION` | Node 24.16.0 via `NODE_VERSION` |
| Start command | `npm run start:api` | `npm run start:worker` |
| Health check path | `/api/v1/health/ready` | Worker logs and a completed synthetic job |
| HTTP binding | Render-provided `PORT` on `0.0.0.0` | No public endpoint |
| `SERVE_WEB` | `false` | Omit |
| `DATABASE_URL` | `postgresql://lf_demo_api.PROJECT_REF:API_DB_PASSWORD@POOLER_HOST:5432/postgres` | `postgresql://lf_demo_worker.PROJECT_REF:WORKER_DB_PASSWORD@POOLER_HOST:5432/postgres` |

| Environment variable for both services | Value |
| --- | --- |
| `NODE_ENV`, `HOSTED_DEMO`, `PUBLIC_DEMO`, `LOCAL_DEMO` | `production`, `true`, `true`, `false` |
| `AI_PROVIDER`, `EMBEDDING_PROVIDER` | `sample` for both |
| `GOOGLE_LIVE_OUTREACH`, `GOOGLE_LIVE_INVITES` | `false` for both. Leave Google and live AI credentials unset. |
| `REDIS_URL` | The private Render Key Value connection string |
| `APP_ORIGIN` | Exact Vercel HTTPS production origin, no trailing slash |
| `SUPABASE_URL` | `https://PROJECT_REF.supabase.co` |
| `SUPABASE_PUBLISHABLE_KEY` | Dedicated project publishable key |
| `SUPABASE_DEMO_AUTH_KEY` | Private Supabase secret key for Admin Auth |
| `SUPABASE_STORAGE_SERVICE_KEY` | Private Supabase secret key for Storage |
| `DATABASE_CA_BASE64` | Base64-encoded Supabase CA file |
| `DEMO_PROVISIONER_DATABASE_URL` | `postgresql://lf_demo_provisioner.PROJECT_REF:PROVISIONER_DB_PASSWORD@POOLER_HOST:5432/postgres` |
| `DEMO_RATE_SECRET` | Same private 64-character random hexadecimal value on both services |
| `DEMO_TTL_MINUTES`, `DEMO_PER_IP_HOUR`, `DEMO_MAX_WORKSPACES` | Defaults `120`, `5`, `30`. A separate project-wide limit allows 20 starts per five minutes. |
| `DEMO_TRUST_PROXY_HOPS` | Blueprint starts at `1`. Verify the closest Render proxy overwrites or appends the real client address before enabling public traffic. Use `0` for direct local connections. |

### Managed Redis

The Blueprint uses a Render **Key Value** instance named `leadforge-portfolio-queue` in Singapore, with `256mb`, `noeviction`, `journal-snapshot` persistence, and no external access. With manual setup, create the Key Value instance in the same region, open **Connect**, and copy its **Internal URL** into `REDIS_URL` on the API and worker. Both services must use the same isolated Redis namespace. An alternative managed Redis service must be reachable from Render, support BullMQ, retain queue data, prohibit key eviction, and use a TLS connection when accessed over a public network. [Render Key Value](https://render.com/docs/key-value)

The proposed free API can sleep on inactivity. The continuous Render worker and persistent Key Value in this Blueprint require billable plans. PostgreSQL remains authoritative for queued AI work and automation state. Approve those plans before applying the Blueprint. [Render free-tier limits](https://render.com/docs/free) · [Render pricing](https://render.com/pricing)

## Vercel

After approval, import the portfolio source repository. Set **Framework Preset → Vite**, **Root Directory → repository root**, and **Node.js Version → 24.x**. The repository `vercel.json` sets installation to `npm ci --include=dev`, build to `npm run build`, and output to `apps/web/dist`. The rewrite serves the SPA for direct routes such as `/pipeline`. The frontend requires no production startup command. [Repository Vercel configuration](../../vercel.json) · [Vercel project settings](https://vercel.com/docs/project-configuration/project-settings) · [Vercel Node.js versions](https://vercel.com/docs/functions/runtimes/node-js/node-js-versions)

Under **Settings → Environment Variables**, set **Production** `VITE_API_ORIGIN` to the backend's HTTPS origin, without a path. Build again after changing it. The frontend gets the Supabase URL and publishable key from the API's configuration endpoint. Install only the public API origin on Vercel. The API accepts the one Vercel origin configured in `APP_ORIGIN`. Preview domains need their own separately configured API and origin. [Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite) · [Vercel environment variables](https://vercel.com/docs/environment-variables)

## Release checks

1. Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run test:api`, `npm run test:e2e`, and `npm run test:hosted-demo` locally. The hosted test serves a production frontend build on a separate origin from the API and uses disposable local PostgreSQL, Supabase Auth and Storage, and Redis.
2. After provisioning, verify the actual Vercel deep link, API readiness, Supabase Auth signup restrictions, TLS, and the API and worker database connections.
3. Start two sessions from the same approved origin in separate browsers. Each should have the original Demo Agency totals and its own data. Try a forwarded-header override and a second trusted connection to confirm client IP rate limiting and origin behavior. Check sample qualification, a private knowledge document, a simulated send, and a confirmed opt-out.
4. Verify expiry and cleanup using a short-lived test workspace. Access ends at expiry even if the worker is offline. The worker later removes that workspace's private files, database data and synthetic profile and Auth identity. PostgreSQL cascades remove document chunks and pending job records. Any Redis job with a deleted workspace is ignored. Cleanup retries with backoff, and closed reservation records are retained for at least an hour for rate limiting. Monitor `demo_cleanup_retry` and active capacity. Quotas cap each workspace at 40 AI requests per hour and 12 documents with up to three pending.
5. Review the original 48-hour stability gate separately. Run a short authorized hosted smoke check against the actual stack before sharing the portfolio link.
