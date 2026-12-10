# LeadForge AI

**LeadForge AI** is an independent portfolio project developed by **Umar Abdullah**. It is a sales CRM for qualifying prospects, reviewing outreach, moving deals through a pipeline, and tracking follow-ups.

[Open the live portfolio demo](https://leadforge-ai-coral.vercel.app)

**Explore interactive demo** opens a temporary, private **Demo Agency** workspace with fictional leads and deals. The public Gemini mode uses Gemini 3.5 Flash-Lite for qualification, reply analysis, outreach and proposals, and assistant tool calls. Gemini Embedding 001 powers semantic search and citations from the prepared service guide. The demo is for adults in supported regions and needs no visitor API key or email connection. Email delivery is simulated. Use the [sales walkthrough](#replay-the-sales-journey) to run the offline sample workflow locally.

The hosted portfolio uses Vercel Hobby for the frontend, API and queue consumer, with Supabase Free for the database, Auth, private Storage and scheduled recovery. Docker, Redis and BullMQ remain the local development environment. Use the [local setup](#windows-setup) or follow the [Vercel deployment guide](docs/leadforge/vercel-portfolio.md).

## Architecture

| Component | Responsibility |
| --- | --- |
| React, TypeScript, and Vite | CRM, accessible pipeline controls, review dialogs, and reporting |
| Express and Supabase Auth | Session verification, workspace authorization, and temporary demo provisioning |
| PostgreSQL, pgvector, and Supabase Storage | CRM data, row-level isolation, hybrid document retrieval, and private files |
| Vercel Queues and Supabase Cron | Hosted queue delivery and PostgreSQL-backed recovery for AI jobs, indexing, automations, and demo cleanup |
| BullMQ worker and Redis | Persistent worker for the local Docker environment |

AI suggestions require review before changing CRM records or approving delivery. The PostgreSQL outbox drives background work, and model-version checks keep sample and Gemini vectors separate. [Architecture and ERD](docs/leadforge/architecture.md)

## Verification highlights

| Local benchmark at 20 concurrent clients | p95 across two runs |
| --- | ---: |
| Lead list API | 344.8–359.5 ms |
| Analytics API | 297.1–401.4 ms |
| Qualification job acknowledgement | 390.8–482.8 ms |

The local benchmark used 10 synthetic workspaces and 10,000 leads. Job acknowledgement measures submission to the queue. Live Gemini evaluation separately returned valid output for 15 of 16 operations on a representative holdout. The two targeted live deadline cases subsequently both preserved “before.” Live Gemini embeddings also retrieved a PDF citation from a query with zero keyword matches. [Measurements and verification](docs/leadforge/verification.md) · [Optional live Gemini setup](docs/leadforge/live-verification.md)

## Windows setup

Use Node.js 22 LTS at version 22.12 or later, or Node.js 24 LTS. Start Docker Desktop in Linux container mode and run the following commands from the project root in PowerShell.

```powershell
npm.cmd ci
if (!(Test-Path .env)) { Copy-Item .env.example .env }
docker compose up -d --build --wait
npm.cmd run db:migrate
npm.cmd run db:seed
npm.cmd run dev
```

Choose **Explore interactive demo** on the local sign-in page to open the seeded Demo Agency workspace. The local Docker setup also seeds Second Studio for automated isolation tests. Mailpit displays local signup and password-reset messages. [Local app](http://localhost:5173) · [Local Mailpit](http://localhost:58025)

| Component | Local address | Command |
| --- | --- | --- |
| Vite frontend | `http://localhost:5173` | `npm.cmd run dev:web` |
| Express API | `http://127.0.0.1:4000/api/v1` | `npm.cmd run dev:api` |
| Background worker | Polls its PostgreSQL outbox and Redis queue | `npm.cmd run dev:worker` |
| PostgreSQL with pgvector | `127.0.0.1:55432` | `docker compose up -d --build db` |
| Supabase Auth | `127.0.0.1:55431`, proxied at `/auth/v1` | `docker compose up -d auth mail` |
| Private Supabase Storage | `127.0.0.1:55434` | `docker compose up -d storage` |
| Redis | `127.0.0.1:56379` | `docker compose up -d redis` |

Use `npm.cmd run dev` for all three app processes or start them in separate PowerShell terminals. If the dev stack is already running, `npm.cmd run dev` prints its URL. `docker compose down` stops the containers and preserves the named volumes. Re-running migration and seed commands preserves existing CRM edits. The sample login password is `LeadForge-demo-2026!`.

## Replay the sales journey

1. Open **Try the demo workflow** on the Demo Agency overview. The demo uses November 24, 2026. It shows $114,500 open across seven deals, $36,500 won, 42% conversion and three overdue follow-ups.
2. Choose **Start with the sample CSV**, then **Use sample CSV** and **Preview rows**. Import the ready Meridian Studio row and choose **Open imported lead**. If Meridian already exists, choose **Find Meridian Studio** from the preview.
3. Open the imported lead and choose **Qualify lead**. The sample result is 77 with four of five factors backed by evidence. Review the proposed fields and save the qualification. Horizon Commerce scores 84, with its engagement evidence linked to the November 19 discovery call.
4. Open **Drafts**, generate a follow-up draft, and choose **Review approval**. For this synthetic exercise, record outreach permission as **Permitted** if it is Unknown. Approve the exact version, then confirm **Simulate delivery**. The Activity tab shows the simulated delivery and the recipient. Editing an approved version requires a new approval.
5. Convert the qualified lead to a deal. Move it from Qualified to Proposal with the stage picker or by dragging the card. Give a reason when moving to Won or Lost or when reopening a closed deal.
6. Add a follow-up from the deal and choose **Open follow-up** in the confirmation. For an overdue example, set the due date to November 23, 2026. Click **Complete**, then check the updated totals on **Overview**. Use the board or list view and the chart data table as needed.

The original demo fixtures are in `docs/leadforge/fixtures`. The second demo account belongs to Second Studio. It has a separate Horizon contact with the same email address.

## Verification commands

Run the integration and browser checks with the local app stack running in another terminal.

```powershell
npm.cmd run lint
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
npm.cmd run test:api
npx.cmd playwright install chromium
npm.cmd run test:e2e
npm.cmd run test:hosted-demo
```

For an existing Chromium installation, set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to its absolute executable path and run the end-to-end tests. The browser suite creates two isolated demo workspaces and removes those test workspaces afterward. Screenshots are in `test-results`. The API exposes [OpenAPI JSON](http://localhost:5173/api/v1/openapi.json).

## Invite-only hosted demo

The Render Blueprint, separate Supabase project setup, reviewer provisioning, and hosted acceptance checks are documented in [Hosted demo](docs/leadforge/hosted-demo.md). Use the regular Windows setup above for the local Docker demo.

## Configuration and permissions

Use `.env.example` as the configuration reference. The worker defaults to labeled sample output and records AI usage and failures. To use the live qualification and drafting adapter, set `AI_PROVIDER=live` and supply an OpenAI-compatible chat completions URL, API key and model. For a general deployment outside the invite-only demo, set `LOCAL_DEMO=false`, configure the server and Vite Supabase URL and publishable keys, and provide the hosted PostgreSQL and Redis URLs. Build the frontend with its hosted environment settings. The database connection used by the API needs permission to switch to the PostgreSQL `authenticated` role. The migration and worker connections need the privileges to provision and process workspace records.

Workspace owners manage settings, invitations, roles and automation rules. Owners and managers can approve outreach and view sales activity. Representatives can manage assigned leads and tasks. Express checks membership on each scoped request and runs ordinary data transactions under the authenticated PostgreSQL role and verified user ID, with row-level security and tenant-aware foreign keys. Invitation links expire and must be accepted by the verified email address they were issued to.

## Knowledge base

In **Knowledge base**, owners and managers can upload PDF, TXT, or Markdown files and choose workspace or staff-only access. The worker saves originals under a workspace and document ID in the private `leadforge-knowledge` Supabase Storage bucket. Uploads with identical bytes and access return the existing document. Search and the assistant combine PostgreSQL full-text and vector retrieval. Citation links open the exact passage and show the page for PDF sources. Outreach drafts use workspace-visible sources so staff-only information stays out of drafts shared with representatives.

**Reindex** extracts from the original and reuses vectors for unchanged passages under the same embedding model. Existing text records keep their IDs and keyword index. Reindexing them moves their originals to Storage and adds vectors. Removing a document immediately excludes its passages from retrieval while the worker removes the original and indexed rows. Use **Retry indexing** or **Retry removal** when a document reports a failure.

| Environment variable | Purpose |
| --- | --- |
| `EMBEDDING_PROVIDER` | Defaults to `sample`, which uses deterministic local term vectors for offline testing. Set `live` to use the configured provider. |
| `EMBEDDING_API_URL`, `EMBEDDING_API_KEY`, `EMBEDDING_MODEL` | Required with `EMBEDDING_PROVIDER=live`. Use an OpenAI-compatible embeddings endpoint that accepts `dimensions: 384`. Set the same values for the API and worker. |
| `EMBEDDING_VERSION` | Defaults to `1`. Change it when the provider model revision changes, then reindex documents. Search uses vectors from the active model and version alongside keyword matches. |
| `SUPABASE_STORAGE_URL`, `SUPABASE_STORAGE_SERVICE_KEY` | Optional for the default local Docker stack. For a custom Storage endpoint or hosted project, configure Storage on the worker with a server-only service key. The default hosted endpoint is `SUPABASE_URL/storage/v1`. |
| `AI_PROVIDER`, `AI_API_URL`, `AI_API_KEY`, `AI_MODEL` | Generation uses the existing sample or live chat adapter independently of embeddings. Live CRM assistant mode requires an OpenAI-compatible chat model with function calling. |

Uploads are limited to 8 MB, 100 PDF pages, and 180 passages. TXT and Markdown use UTF-8. Scanned PDFs need OCR before upload, and encrypted PDFs need an unlocked copy. Live embeddings send document passages and queries to the configured embedding provider. Local sample mode and the fixture tests make those calls locally or mock the provider response.

## CRM assistant

Open **AI assistant** to check priority leads, overdue tasks, contact activity, pipeline totals, or workspace documents. The workspace's suggested questions work in offline sample mode. Try **Show lead details for Horizon Commerce** or **Show pipeline by stage**. Pipeline totals are calculated in PostgreSQL and grouped by currency. History is private to your account in the active workspace.

To try a suggestion in the demo, ask **Create a follow-up task for Horizon Commerce due tomorrow titled Confirm scope** or **Generate a proposal draft for Horizon Commerce**. Review the fields in the action card, then confirm or reject. Sample mode also supports requests such as **Update Horizon Commerce timeline to six weeks** and **Move Atlas Health to Proposal**. Include a reason after **because** when closing or reopening a deal. Use the exact company or contact name when a match is ambiguous. A draft suggestion queues generation after confirmation. Send approval remains in the Outreach workflow.

See the [architecture notes](docs/leadforge/architecture.md) for the tool registry, request limits, permission checks, and confirmation flow.

## Workflow automation

In **Automations**, owners can create, edit, enable, disable, and review versions of rules. Managers can inspect rules and run history. Each rule combines one trigger, up to six conditions, and up to four actions. Conditions are evaluated together against the triggering event.

Choose **Use example** to start with a priority qualification review, a Negotiation follow-up, a due-task reminder, a proposal draft from an analyzed reply, or confirmed opt-out suppression. Review and save the example to activate it. A workflow can assign a follow-up to the current record owner, post an in-app notification, queue an unapproved draft, or put a proposed lead change in the assignee's **AI assistant** for confirmation.

The run history shows the triggering record, rule version, timestamp, and the result and attempts for each action. **Retry failed actions** resumes the failed steps and retains completed effects. The scheduler checks due dates in the workspace time zone and emits one event per task and due date. Demo workspaces use their fixture date. Existing rules and their run history carry forward through the migration.

## Gmail and Google Calendar

Open **Automations → Google integrations** as a workspace owner to connect or disconnect an account. Choose Gmail import, Gmail sending, and Calendar independently. Each workspace can connect one account, and an account can be active in one workspace. Owners and managers can view operation history and use the enabled CRM features. Google connections, delivery, and invitations are disabled in hosted demo modes.

For controlled local testing, use a dedicated Google test account and keep both live delivery switches off.

1. In Google Cloud Console, select a project. In **APIs & Services → Library**, enable **Gmail API** and **Google Calendar API** for the capabilities you plan to test. [Enable Google Workspace APIs](https://developers.google.com/workspace/guides/enable-apis)
2. In **Google Auth Platform → Branding**, configure the app name, support email, and developer contact. In **Audience**, choose **External** with publishing status **Testing**, then add the test account under **Test users**. An eligible organization can use **Internal** for accounts in its own Google Workspace. [Configure the consent screen](https://developers.google.com/workspace/guides/configure-oauth-consent)
3. In **Data Access**, add `openid` and `https://www.googleapis.com/auth/userinfo.email` for the verified account identity. Add `https://www.googleapis.com/auth/gmail.readonly` for synchronization, `https://www.googleapis.com/auth/gmail.send` for sending, and `https://www.googleapis.com/auth/calendar.events.owned` for Calendar. Gmail read access is a restricted scope and send access is sensitive. External production use can require Google verification and a security assessment. Refresh tokens for Gmail and Calendar in External Testing generally expire after seven days. [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) · [Calendar scopes](https://developers.google.com/workspace/calendar/api/auth) · [Google token expiration](https://developers.google.com/identity/protocols/oauth2#expiration)
4. In **Google Auth Platform → Clients**, create a **Web application** OAuth client and add `http://localhost:5173/api/v1/integrations/google/callback` under **Authorized redirect URIs**. Open the app on that same origin. If your port or hostname differs, register the exact URI and set both `APP_ORIGIN` and `GOOGLE_REDIRECT_URI`. [Create access credentials](https://developers.google.com/workspace/guides/create-credentials) · [Web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server)
5. Add the server settings below to the local `.env`, run `npm.cmd run db:migrate`, and restart the API and worker. For Gmail, create the `LeadForge` label and apply it to the conversations and new replies you want to import. Use **Sync now** and check the **Gmail conversations** section in **Inbox**.

| Server environment variable | Purpose |
| --- | --- |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Required OAuth web application credentials for the API and worker. |
| `GOOGLE_TOKEN_KEY_BASE64` | Required Base64-encoded 32-byte encryption key shared by the API and worker. Generate it with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Keep it private and retain it while connections exist. |
| `GOOGLE_REDIRECT_URI` | Optional exact OAuth callback URI. Defaults to `APP_ORIGIN` plus `/api/v1/integrations/google/callback`. |
| `GOOGLE_GMAIL_LABEL` | Optional import label. Defaults to `LeadForge`. |
| `GOOGLE_LIVE_OUTREACH`, `GOOGLE_LIVE_INVITES` | Both default to `false`. Enable only for explicitly authorized live tests. LeadForge asks for separate confirmation for each live draft send and Calendar change that will notify attendees. |

**Gmail.** The first synchronization imports labeled messages from the last 30 days. The worker then checks Gmail history about every 15 minutes, with a new bounded import when a history cursor expires. It preserves original MIME and provider identifiers in PostgreSQL. The inbox renders plain text and supports manual linking when there is no unique CRM contact match. Owners can opt into automatic analysis of matched replies with the configured AI provider. Those replies enter the existing analysis, proposal automation, and human opt-out review workflow. Imports skip removed messages and messages over the 5 MiB encoded MIME limit. Attachments stay in the stored MIME. Disconnecting revokes account access and keeps imported CRM history. [Gmail synchronization](https://developers.google.com/workspace/gmail/api/guides/sync)

**Outreach.** **Simulate delivery** is the default. When sending is enabled, **Send with Gmail** queues only the reviewed approved version. The worker checks the current account, reviewer role, recipient, and outreach permission before sending. An uncertain attempt stays on the draft without an automatic resend. **Check Gmail send status** can verify a matching message in Sent when read access is enabled for the same connection. [Gmail send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send)

**Calendar.** Use **Schedule meeting** in Google integrations, link a task, lead, or deal, and review the times and IANA time zone before confirming. The meeting is written to the connected account's primary calendar. Keep attendees blank to verify private meeting creation, updates, and cancellations with both live switches off. For an authorized invitation test, enable the invitation switch and confirm attendee notifications in the review form. [Calendar event creation](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert)

The Google integration tests use mocked OAuth, Gmail, and Calendar endpoints with real local Supabase Auth and PostgreSQL. The browser tests use integration fixtures. Live Google account verification requires the credentials and project setup above. [Verification report](docs/leadforge/verification.md)

## Analytics and forecasting

Open **Reports** and apply a date range, owner, deal stage, source, or currency. The stage and sales tables show the pipeline as of the end of the selected period. Won and lost revenue use closing transitions in the period. A deal reopened by the end of that period returns to the open pipeline. Lead conversion counts leads created in the date range, with conversions by the end of that range. Stage and currency filters constrain qualifying deals in the numerator. Follow-up completion counts tasks due in the period and completed by the report end. A rate with an empty denominator shows **Unavailable**. Monetary totals, averages, and estimates stay separated by currency.

The monthly forecast uses the current open pipeline, expected close dates from today through the next five calendar months, and deal amount multiplied by closing probability. Estimates exclude unscheduled and past-due deals. **At-risk deals** flags open opportunities with a missed close date, an overdue follow-up, or 30 or more days in their current stage. Owners can change the stage defaults. Owners and managers can override a specific deal's probability with an audit reason and restore the default. Moving a deal applies the probability for its new stage.

Representatives see their assigned records. Owners and managers can view team performance and download an audited CSV of the active report. Report downloads include financial totals and team performance when authorized. Treat exported files as workspace data.

## AI usage and operations

In **Workspace settings**, owners and managers can view AI usage and background work. The default allowance is 500 operations per rolling hour. Public demo workspaces have a fixed allowance of 40. Qualification, drafting, reply analysis, assistant turns, and embedding batches count separately. Durable worker retries reserve another metered operation. Exhausted quotas leave manual workflows available, and search can fall back to keywords. The usage view separates sample runs, actual provider token counts, estimates based on text length, and unavailable counts. To calculate optional estimated USD cost, set `AI_INPUT_USD_PER_MILLION`, `AI_OUTPUT_USD_PER_MILLION`, and `EMBEDDING_INPUT_USD_PER_MILLION` for the configured models.

Use `/health/live` and `/health/ready` on the Express API. The local readiness endpoint checks PostgreSQL, Redis, and Supabase Auth. Workspace settings show pending work, failures, and oldest pending age. Request and worker logs contain structured operation, status, latency, and receipt fields. API requests and credential changes use existing workspace authorization and RLS.

Run the local rehearsals with the application in sample mode. The operations rehearsal starts a disposable Docker project on ports 56431, 56432, 56434, 56380 and 58026 with an API on 4081. Run it separately from the hosted-mode rehearsal, which shares the Docker override ports.

```powershell
npm.cmd run eval:ai
npm.cmd run test:operations
```

The operations rehearsal creates synthetic workspaces, takes a PostgreSQL custom-format dump, restores it to a fresh database in the disposable project, checks row counts, a lead checksum, and restored RLS, then runs a concurrent HTTP workload and worker restart. For production recovery preparation, store dumps in access-controlled encrypted storage and back up the matching Supabase Storage objects and configuration separately. Restoring documents requires their matching Storage objects. Test database and Storage restoration together before publishing a recovery objective. [Architecture and data lifecycle](docs/leadforge/architecture.md) · [Verification report](docs/leadforge/verification.md)

## Local release preparation

In **Workspace settings**, a local account can export its own data or erase its account. A workspace owner can export or delete the workspace. Export the required records before erasure. The worker completes private Storage and database cleanup after workspace access closes.

The repository includes a GitHub Actions check workflow, a prepared invite-only deployment configuration, and a separate local 48-hour soak. Controlled external features require authorization and dedicated test credentials. See the role matrix, operational recovery commands, timed demo and readiness gates. [API permissions](docs/leadforge/api.md) · [Runbook and soak commands](docs/leadforge/runbook.md) · [Controlled provider checks](docs/leadforge/live-verification.md) · [Release checklist and demo](docs/leadforge/release.md)
