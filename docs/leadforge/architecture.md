# LeadForge AI architecture

The React UI calls the Express API with a Supabase Auth session. The API verifies identity, resolves membership and the workspace date, and runs workspace queries in a PostgreSQL transaction under the `authenticated` role. Row-level security applies along with workspace keys and record ownership. The worker processes AI jobs through the transactional outbox and BullMQ. It polls separately for automation and document work. Private Supabase Storage holds document originals.

## Public portfolio

```mermaid
flowchart LR
    Browser[Visitor browser] --> Vercel[Vercel Vite frontend]
    Browser --> API[Vercel Express function]
    Browser --> Auth[Dedicated Supabase Auth]
    API --> Auth
    API --> PG[(Supabase PostgreSQL and pgvector)]
    API --> Queue[Vercel Queues]
    Cron[Supabase Cron] --> Hook[Vercel recovery hook]
    Hook --> Queue
    Queue --> Worker[Vercel queue consumer]
    Worker --> PG
    Worker --> Storage[Private Supabase Storage]
    API --> Gemini[Gemini API]
    Worker --> Gemini
```

The public API accepts the configured Vercel origin. A separate provisioner database role reserves capacity using a keyed IP hash and seeds the Demo Agency workspace and knowledge document. Supabase Auth issues a session for a preconfirmed synthetic account. Each identity is the owner of just its private workspace. PostgreSQL RLS and the API enforce expiry while the worker removes private files, dependent rows, and the marked Auth account. The database and queue are dedicated to the portfolio. See the [hosting guide](public-portfolio.md) for limits and rollout checks.

In live Gemini mode, Vercel country metadata and an adult declaration determine demo admission. The API and worker use workspace-specific fixture IDs to authorize the fictional input. The assistant sends approved prompts and verified fixture passages. CRM tool results stay in LeadForge and come from workspace-scoped queries in PostgreSQL. Private quota tables share provider concurrency, reservations, circuit state and cooldowns across serverless instances. Stored document vectors carry the configured model version. For the hosted configuration, see the [Vercel deployment guide](vercel-portfolio.md#enable-live-gemini-in-production).

## CRM assistant

```mermaid
flowchart LR
    UI[Assistant UI] --> API[Workspace API]
    API --> Planner[Sample or live planner]
    Planner --> Registry[Typed read-only tools]
    Registry --> DB[(PostgreSQL and pgvector)]
    API --> Review[(Private history and pending suggestions)]
    UI --> Confirm[Explicit confirmation]
    Confirm --> Services[Existing CRM services]
    Services --> DB
    Services --> Queue[Existing draft outbox and worker]
```

`POST /ai/chat` takes a question in the active workspace. The sample planner matches supported phrases locally. The live planner uses the existing OpenAI-compatible chat adapter. Its six available functions are `list_priority_leads`, `list_overdue_tasks`, `get_lead_details`, `get_contact_activity`, `get_pipeline_summary`, and `search_knowledge`. Zod rejects unknown tool arguments, including attempts to supply workspace or user identity. The registry runs parameterized queries using the already authenticated database connection. PostgreSQL calculates pipeline amounts by currency and stage and returns decimal strings. The server renders CRM facts from tool results and checks any model-selected knowledge quote against an accessible passage.

The live planner receives a bounded transcript and at most five tool calls per turn. It has up to three provider rounds, a 750 completion-token cap per request, byte limits on prompts and responses, and a 22-second planning deadline. Individual database statements in chat have a four-second timeout. The per-member workspace allowance is 30 saved turns per hour. Tool text is treated as untrusted data. The trace stores server-generated IDs, tool names, and validation outcomes.

`GET /assistant/turns` returns the member's last 20 turns in that workspace. Record and document citations are checked again when history is read. An answer with a revoked source is replaced by an unavailable-source message. Sample follow-ups such as “show activity for this lead” can use the most recent accessible lead citation.

An explicit request can produce a single pending task, lead edit, deal transition, or draft suggestion. A suggestion stores the exact review fields and the server-read lead and contact row revisions or deal version. `POST /assistant/actions/:id` accepts a reject decision or a confirm decision with `confirmed: true`. The endpoint locks the suggestion and checks current access and record revisions before calling the same CRM services as the ordinary UI. The decision, change, and audit event commit together. Repeated confirmation returns the saved decision and creates no second change. Draft confirmation creates a job for the existing worker. Approval and simulated delivery continue through Outreach.

## Workflow automation

```mermaid
flowchart LR
    Change[CRM or AI result transaction] --> Events[(PostgreSQL rule events)]
    Due[Workspace due-date scheduler] --> Events
    Events --> Matcher[Version and condition matcher]
    Matcher --> Runs[(Rule runs and action receipts)]
    Runs --> Worker[Transactional action executor]
    Worker --> CRM[Tasks, notifications, and assistant review]
    Worker --> Outbox[(Draft job and AI outbox)]
    Outbox --> Queue[BullMQ worker]
    Worker --> Suppression[(Pending draft suppression)]
```

PostgreSQL triggers write qualification, lead-priority, stage, reply-analysis, and opt-out events in the transaction that commits the source change. The scheduler stores one due event per task and due date using the workspace time zone or demo date. Rule versions contain shared Zod-validated conditions and actions. The matcher selects the eligible version at the event timestamp and commits the run and its action rows together. A unique workspace, rule, and event key makes repeated dispatch safe.

Workers claim eligible action rows with `FOR UPDATE SKIP LOCKED`. Each action receipt is unique by workspace, run, and action position. The action's CRM writes, audit event, and completed receipt commit together. A stopped worker leaves uncommitted work available to another worker. Failed actions retry twice with one- and two-second delays. A rule owner can requeue failed actions after automatic retries end. Successful and skipped actions retain their results. Disabling a rule, changing a source's eligibility, or revoking its author's owner access is checked before execution.

Workflow tasks carry an automation depth. Their due events can create reminders, while another task-creation action on that branch is skipped. Draft actions write through the existing jobs and outbox service. The AI worker checks the lead again before generating and saving an automated draft. Human draft approval and recipient permission checks still apply. The opt-out action records suppressions for current approved, undelivered versions. Simulated and Gmail delivery share the same approved-version and contact permission checks. PostgreSQL blocks queued Gmail deliveries in the transaction that records a contact's opt-out.

Lead update recommendations reuse the assistant's private action review. The record assignee must confirm the specific values before they are applied. Automation conditions use event data. Reply-driven rules detect direct proposal requests in the sender's text, treating quoted history and model output as evidence rather than instructions.

## Google integration

The OAuth client uses separate Gmail read, Gmail send, and Calendar grants. Connect records a hashed, single-use ten-minute state and an encrypted PKCE verifier scoped to the initiating owner and workspace. Google's callback forwards the one-time result to the fixed app origin. The authenticated finish endpoint consumes the same workspace and user's pending state before exchanging the code and verifying account identity. The browser receives connection metadata. The API and worker keep OAuth tokens in a private PostgreSQL table using AES-256-GCM with the workspace, Google account, and token purpose as authenticated data. [Web-server OAuth](https://developers.google.com/identity/protocols/oauth2/web-server) · [Google identity claims](https://developers.google.com/identity/openid-connect/openid-connect)

PostgreSQL stores synchronization, delivery, Calendar, reconciliation, and revocation work in `google_jobs`. A connection generation invalidates old work after disconnection or account replacement. The worker claims jobs with `FOR UPDATE SKIP LOCKED` and a two-minute lease. Retryable background failures have bounded exponential delays. Send leases that expire become uncertain. Disconnect immediately disables access, then queues revocation and removes local credentials after Google acknowledges it. The connection owner and the actor's current permissions are checked when processing side effects.

Gmail synchronization uses a label-scoped initial import and a durable Gmail history cursor. Each page checkpoints its progress in the transaction that writes the imported message rows and any CRM activities or analysis jobs. Workspace, Google account, and provider IDs enforce uniqueness. Auto-linking requires a unique active lead matched by participant email. Staff can manually link an unmatched thread. Message bodies pass through the existing conversation analysis, which can publish rule events and recommend an opt-out for human review. Gmail send attempts are unique by workspace and approved version. The worker locks the current lead and contact before sending raw MIME. A transport error or interrupted send becomes uncertain. A Sent lookup verifies the deterministic Message-ID and only records a receipt. [Gmail synchronization](https://developers.google.com/workspace/gmail/api/guides/sync) · [Gmail send](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/send)

Calendar operations pin the authorized CRM reference, Google account, event ID, and local version. A client-generated event ID, private ownership and version fields, and conditional updates protect against duplicate creates and concurrent changes. The worker checks the provider event before retries. An uncertain operation that may have invited attendees can be verified through a read-only check. The API and worker both require explicit authorization before notifying guests. [Calendar events insert](https://developers.google.com/workspace/calendar/api/v3/reference/events/insert) · [Calendar resource versions](https://developers.google.com/workspace/calendar/api/guides/version-resources)

## Reports and forecasting

The analytics API executes a parameterized PostgreSQL statement under the caller's RLS role. Cohort CTEs read leads by acquisition date and tasks by due date. An indexed lateral lookup selects each deal's latest stage at the report end, including transitions after a reopen. Stage age uses that entry date. Amount, owner, and source use their current CRM values because these fields have no historical snapshots. Monthly forecast estimates read the current open pipeline, sum deal amount times stored probability, and group by close month and currency. Deal stage history stays authoritative for dates. Owners can update defaults, while staff overrides record actor, prior value, new value, and reason. Changing the stage resets an override.

Staff exports use the same filters and SQL result as the report. The server records the export and escapes spreadsheet formula prefixes in user-controlled fields. Representatives cannot export or read team breakdowns. A tenant's ordinary records, assistant history, knowledge sources, integration status, and worker history retain their existing RLS and service-level checks.

## Usage and reliability

PostgreSQL records each metered operation before provider invocation and serializes reservations per workspace for the rolling hourly limit. A separate bounded pool keeps quota receipts independent of assistant and retrieval transactions that hold CRM connections. Receipts record provider mode, model, operation, outcome, latency, token source, and optional estimated cost. Provider-reported counts take precedence. Live responses without usage metadata use text-length estimates, and sample runs have no billable token or cost figure. Document uploads enforce file, pending-work, and total-record caps. Provider response parsing is bounded.

API logs emit allowlisted fields with request IDs and stable route templates. Worker logs use operation names and receipt IDs. Exception objects, SQL details, tokens, prompts, and message bodies stay out of these logs. Role, record access, configured integrations, and human approval are checked at the service boundaries. The local Auth user lookup calls Supabase directly so internal token verification does not consume the public Auth route's abuse limit. Keep the `leadforge` database schema private to API and worker roles and use Supabase Auth and Storage with their assigned credentials.

The AI queue dispatches from the PostgreSQL outbox. If PostgreSQL still marks a job queued or running two minutes after dispatch and Redis has lost its job, the dispatcher restores it from the outbox. Worker result writes guard on the current database job state. Redis retries have bounded exponential backoff with jitter, and the graceful shutdown path drains in-flight worker activity. Workflow, Google, and document queues use their own persisted recovery behavior. The operations API shows queue depth, oldest pending age, and failures to staff.

## Data lifecycle and backup

Leads are archived for CRM history. Document removal immediately excludes passages from search, then deletes the original in private Storage and its indexed rows. Gmail disconnection revokes OAuth access and removes server-side credentials. Local account and workspace exports are scoped at the API. A workspace deletion marker closes RLS access before cleanup. The worker removes stored originals using the Storage API, drops indexed data and cascades tenant-owned rows. Account deletion revokes the local Auth identity and keeps a pseudonymized profile key for retained shared history. Workspace and request locks fence erasure against new work. [Data and retention runbook](runbook.md#retention-and-requests)

The disposable restore rehearsal checks both the `leadforge` and `auth` schemas, RLS, migrations, and pgvector. PostgreSQL archives can contain personal data and encrypted OAuth token ciphertext. Control archive access and keep OAuth keys outside the database and dumps. In a real recovery, pair the database archive with the same point-in-time Storage objects and verify retrieval before opening the service. Restore into an isolated environment, verify access, compare record totals and checksums, and enable workers only after assessing pending mail and calendar operations. Restore rehearsals keep live email and invitations disabled.

## Database ERD

```mermaid
erDiagram
    AUTH_USERS ||--o| PROFILES : sign_in_identity
    WORKSPACES ||--o{ MEMBERSHIPS : grants
    PROFILES ||--o{ MEMBERSHIPS : joins
    WORKSPACES ||--o{ LEADS : owns
    COMPANIES ||--o{ CONTACTS : includes
    CONTACTS ||--o| LEADS : represents
    LEADS ||--o| DEALS : converts_to
    DEALS ||--o{ DEAL_HISTORY : changes
    LEADS ||--o{ QUALIFICATIONS : scores
    LEADS ||--o{ ACTIVITIES : discusses
    LEADS ||--o{ TASKS : follow_up
    DEALS ||--o{ TASKS : follow_up
    LEADS ||--o{ DRAFTS : outreach
    DRAFTS ||--|{ DRAFT_VERSIONS : versions
    DRAFT_VERSIONS ||--o{ APPROVALS : authorized
    DRAFT_VERSIONS ||--o{ GOOGLE_JOBS : sends
    GOOGLE_CONNECTIONS ||--o| GOOGLE_TOKENS : encrypts
    GMAIL_THREADS ||--o{ GMAIL_MESSAGES : imports
    GOOGLE_MEETINGS ||--o{ GOOGLE_JOBS : schedules
    WORKSPACES ||--o{ DOCUMENTS : stores
    DOCUMENTS ||--o{ DOCUMENT_CHUNKS : indexes
    DOCUMENTS ||--o| PRIVATE_STORAGE_OBJECT : original
    JOBS ||--o| OUTBOX : dispatches
    RULES ||--|{ RULE_VERSIONS : versions
    RULE_EVENTS ||--o{ RULE_RUNS : triggers
    RULE_RUNS ||--o{ RULE_ACTION_RUNS : records
    ASSISTANT_TURNS ||--o| ASSISTANT_ACTIONS : proposes
    WORKSPACES ||--o{ AI_REQUESTS : meters
    WORKSPACES ||--o| WORKSPACE_ERASURE : cleans_up
```

Tenant records use workspace-scoped identifiers and composite relationships. The Auth profile link is maintained by the application so a pseudonymized profile can retain shared CRM references after erasure. A completed deletion receipt outlives its workspace for the configured retention window.

## Local runtime

```mermaid
flowchart LR
    Browser[React browser app] --> API[Express API]
    Browser --> Auth[Supabase Auth via local proxy]
    API --> Auth
    API --> SQL[(PostgreSQL and pgvector)]
    API --> Private[Private Supabase Storage]
    SQL --> Outbox[Transactional outbox]
    Outbox --> Redis[(Redis and BullMQ)]
    Redis --> Worker[Persistent worker]
    Worker --> SQL
    Worker --> Private
    Worker --> Sample[Sample AI and simulated delivery]
    Worker -. authorized mode .-> External[Configured external adapters]
```
