# Deploy LeadForge AI on Vercel Hobby and Supabase Free

The React/Vite browser app and Express API share one Vercel production origin. Vercel Functions in Mumbai use the same region as the existing `leadforge-portfolio` Supabase project. The public portfolio can run live Gemini on fictional fixtures. Email delivery is simulated and Google account integrations are disabled. Local development still supports sample AI, Docker, Redis and BullMQ.

## Eligibility and capacity

Use a personal Vercel Hobby project for this non-commercial portfolio. Queues is available in beta on Hobby and includes 1,000,000 queue API operations per month. Consumer execution also counts toward Hobby Functions limits. The project uses three Node Functions in one region, with 60-second limits for the API and worker and 15 seconds for the hook. The default Function body limit is 4.5 MB. The browser uploads originals directly to the private Supabase bucket, which allows up to 8 MiB. [Vercel Hobby](https://vercel.com/docs/plans/hobby) · [Queues pricing](https://vercel.com/docs/queues/pricing) · [Function limits](https://vercel.com/docs/functions/limitations) · [Supabase Free](https://supabase.com/pricing)

## 1. Prepare Supabase

Use project `abkriggtyhbxbhkegbjl`. Apply all numbered migrations, including `018_portfolio_gemini.sql` and `019_portfolio_worker_mode.sql`, with the repository migration runner. The existing `demo:setup` command installs the restricted worker, API, and provisioner roles. If these migrations are already recorded in `public.leadforge_migrations`, leave the working role credentials in place. In the Supabase SQL Editor, apply [the Storage policy](../../deploy/vercel/storage.sql) if the `leadforge_reserved_upload` policy is absent. Keep `leadforge-knowledge` private and leave `leadforge` out of the Data API exposed schemas. Supabase public signup and anonymous login should remain disabled.

Retain the private API keys and database CA you used to set up the project. The three runtime DSNs use the same role usernames and passwords with the Supabase **Transaction pooler** on `aws-1-ap-south-1.pooler.supabase.com:6543`. The operator's existing **Session pooler** remains on port 5432. Use the official CA for TLS validation and omit `sslmode` query options when supplying `DATABASE_CA_BASE64`. [Supabase PostgreSQL connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres)

## 2. Create the Vercel project

1. Sign in to a **Hobby** account and import the LeadForge GitHub repository after pushing the Vercel deployment commit. Choose the repository root, **Vite**, and **Node.js 24.x**. Choose a production hostname with the free `vercel.app` suffix.
2. In **Settings → Environment Variables**, enter the [server environment values](../../deploy/vercel/runtime.env.example) for **Production**. Use the private `.env.vercel-portfolio` values when the operator has prepared that file. Set `APP_ORIGIN` to the exact production HTTPS origin. The production build uses the same-origin `/api/v1` path. Leave `VITE_API_ORIGIN` unset. Keep the three DB credentials, Auth and Storage keys, demo rate secret, and Cron secret server-side. Leave Vercel system variables and OIDC enabled for Queues.
3. The repository `vercel.json` sets `npm ci --include=dev`, `npm run build:vercel`, and `apps/web/dist`. It bundles the Node Functions, forwards `/api/v1/*` to Express with a path-only transform, and leaves the caller's query string available for validation. Static assets and the queue Functions are resolved before the SPA fallback. Production Functions run in `bom1`. Deploy after adding environment variables. [Vite on Vercel](https://vercel.com/docs/frameworks/frontend/vite) · [Request path transforms](https://vercel.com/docs/project-configuration/vercel-json#request-path-transform) · [Queue triggers](https://vercel.com/docs/queues)
4. Set **Authentication → URL Configuration → Site URL** in the existing Supabase project to the same Vercel production origin. Verify `/api/v1/health/ready` and open **Explore interactive demo** in two independent browser sessions.

### Enable live Gemini in Production

Set `AI_API_KEY` as a **Sensitive** Production environment variable on the server. Leave `EMBEDDING_API_KEY` unset to share the same key and quota. Never use a `VITE_` prefix for either credential. The API and queue worker read the same settings.

| Variable | Production value |
| --- | --- |
| `AI_PROVIDER` | `live` |
| `AI_MODEL` | `gemini-3.5-flash-lite` |
| `AI_API_URL` | `https://generativelanguage.googleapis.com/v1beta/openai/chat/completions` |
| `EMBEDDING_PROVIDER` | `live` |
| `EMBEDDING_MODEL` | `gemini-embedding-001` |
| `EMBEDDING_API_URL` | `https://generativelanguage.googleapis.com/v1beta/openai/embeddings` |
| `EMBEDDING_VERSION` | `1` |
| `GOOGLE_LIVE_OUTREACH`, `GOOGLE_LIVE_INVITES` | `false` |

The demo requires an 18+ declaration for its professional audience and uses Vercel IP-country data to admit visitors in Australia, Canada, India, Japan, New Zealand, Pakistan, Singapore and the United States. Unknown country codes are denied. Use only server-owned fictional example leads, the prepared incoming reply, the prepared Markdown guide and the suggested questions. The live portfolio disables file uploads and free-text AI prompts. Visitor-entered CRM fields and contact messages stay in the workspace. Google may use free-tier inputs and outputs for product improvement. [Gemini API terms](https://aistudio.google.com/docs/terms) · [Available regions](https://aistudio.google.com/docs/available-regions) · [Vercel geolocation header](https://vercel.com/docs/headers/request-headers#x-vercel-ip-country)

PostgreSQL allows one upstream Gemini call at a time across the API and worker. Each attempt, including retries and individual tool-calling rounds, counts against the corresponding allowance. The defaults below are operating caps. Compare them with the Gemini project's actual limits in AI Studio and lower the applicable variables as needed. Daily allowances reset at midnight Pacific. [Gemini rate limits](https://aistudio.google.com/docs/rate-limits) · [AI Studio quota dashboard](https://aistudio.google.com/rate-limit)

| Model | Requests per minute | Reserved input per minute | Requests per day | Requests per workspace per day |
| --- | ---: | ---: | ---: | ---: |
| Generation | 8 | 120,000 | 48 | 12 |
| Embedding | 10 | 22,000 | 80 | 12 |

To lower defaults, set `PORTFOLIO_GEMINI_GENERATION_RPM`, `PORTFOLIO_GEMINI_GENERATION_TPM`, `PORTFOLIO_GEMINI_GENERATION_RPD` or `PORTFOLIO_GEMINI_GENERATION_WORKSPACE_RPD`. Use the corresponding `PORTFOLIO_GEMINI_EMBEDDING_` names for embeddings. Input is reserved using serialized UTF-8 bytes plus request overhead. Quota entries keep a workspace identifier and counts for up to 48 hours plus the time to the next provider reservation. They contain no prompts, credentials or provider output.

New demo sessions index their seeded guides in private Storage with 384-dimensional vectors under `live:gemini-embedding-001:1`. Earlier sample sessions expire normally and their vectors stay separate. PostgreSQL RLS also routes jobs and documents by workspace admission mode so an older sample worker cannot pick up live work during a rollout. **Reindex** refreshes the guide and reuses vectors only for unchanged passages under the current version. Gemini failures surface in the UI. Search can explicitly return keyword matches while semantic search is unavailable.

## 3. Enable recovery and due tasks

Create two secrets in the existing Supabase project's **Vault** before running [the Cron setup](../../deploy/vercel/cron.sql) in SQL Editor:

| Vault name | Value |
| --- | --- |
| `leadforge_queue_hook_url` | `https://YOUR_PROJECT.vercel.app/api/work-tick` |
| `leadforge_queue_hook_token` | Exactly the value of `LEADFORGE_CRON_SECRET` in Vercel Production |

The setup enables the standard `pg_cron` and `pg_net` extensions and schedules one database check per minute. It sends an authorized request to Vercel only when a PostgreSQL record needs work. The Vercel endpoint publishes a queue wake-up. Check Cron's dashboard and `net._http_response` for the authorized request status without printing headers or Vault values. To pause the hook, run `select cron.unschedule('leadforge-portfolio-queue');`. [Supabase Cron](https://supabase.com/docs/guides/cron) · [Vault and scheduled HTTP](https://supabase.com/docs/guides/functions/schedule-functions)

## How recovery works

Successful API writes request a wake-up after the response. The queue contains a versioned wake-up message without customer data. Short bursts of writes share one wake-up, delayed five seconds so the writes in that window can commit before the worker starts. The existing transactional outbox, jobs, retry timestamps, document claims and automation events remain in PostgreSQL. The consumer acquires a timed PostgreSQL lease, then processes bounded batches with the restricted worker login. Duplicate queue deliveries can find completed work or fail to acquire the lease. PostgreSQL also rediscovers unfinished work after a deployment change, dropped wake-up, or killed Function. An abandoned AI job becomes eligible after 90 seconds. Abandoned document claims use their existing five-minute lease. Delays from the minute scheduler and Function startup can add to these windows.

Upload reservation verifies staff access and available workspace capacity. Supabase Storage RLS authorizes only the uploader, only for the reserved path, and only while the reservation and workspace are active. The API verifies the actual bytes, size and hash before queueing. Originals stay private and completed uploads are indexed by the existing worker code. Expired or canceled reservations are cleaned by the worker. Repeated completion requests keep the same document. Standard Storage uploads above 6 MB work within the 8 MiB cap, while network interruptions may require restarting that upload. [Supabase standard uploads](https://supabase.com/docs/guides/storage/uploads/standard-uploads)

## Verification before sharing

- In two browser sessions, verify separate workspaces and source citations. In live mode use the prepared guide, lead and reply to check semantic search, qualification, assistant tool calling and drafts. Verify that the other session cannot read the document or its passages. In sample mode also verify PDF or text uploads. Check draft approval and simulated delivery, follow-up completion, automation and opt-out safeguards in either mode.
- Verify a genuine queued action completes after removing or withholding its initial notification in a test workspace. Inspect the Supabase Cron run and Vercel Queue consumer logs to confirm recovery. Check deadline reminders and demo expiry with the browser closed.
- Monitor Vercel's usage dashboard and Supabase Free quotas. The app's fixed workspace and document limits remain in force. A Supabase Free project may pause after about a week of low activity. [Project pausing](https://supabase.com/docs/guides/platform/free-project-pausing)

For a controlled rehearsal using the existing hosted test project and a local simulated queue invocation, run `node --import tsx tests/vercel-hosted.local.ts` with the private `.env.vercel-portfolio` file. It creates temporary synthetic workspaces. For ordinary development use the [Docker setup](../../README.md#windows-setup).
