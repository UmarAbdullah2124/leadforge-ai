# LeadForge AI verification

## Hosted Gemini and live retrieval

December 11, 2026. The protected Vercel release passed the live Gemini smoke in separate desktop and mobile browser sessions. The demo required the adult declaration and admitted both sessions in a supported region. Documents, citations, and workspace records were isolated. Arbitrary assistant questions and document uploads were rejected. Gmail and Calendar connections and live operations were disabled.

The hosted queue indexed the fictional Markdown guide with 384-dimensional `live:gemini-embedding-001:1` vectors. PostgreSQL confirmed the storefront paraphrase had zero lexical matches, and the live semantic search returned the guide. The assistant cited the USD 12,000 redesign passage, the browser opened the source, and a Gemini tool call returned the second workspace's server-calculated pipeline totals. In the final staged run the cited answer took 10.19 seconds and the pipeline request took 8.10 seconds. Lead qualification, reply analysis, proposal generation and outreach drafting completed through Vercel Queues in 14.81, 12.28, 17.07 and 7.54 seconds. These are individual end-to-end measurements. The reply kept the original “before December 15” qualifier.

Earlier staging found a PostgreSQL quota-query syntax error, a Gemini assistant output validation failure and an overlapping sample worker. The release uses a model-constrained quote selection response and restrictive worker RLS by workspace admission mode. The hosted worker login was verified in both modes. The quota tables grant access to the private worker and API roles and disallow visitor reads. Local PostgreSQL tests verified concurrent reservation, workspace and global limits, provider cooldown and circuit recovery. The network admission limit was observed on the real deployment. The staged smoke reused synthetic browser sessions after reaching that limit. The Gemini account's dashboard-specific limits and real provider quota exhaustion were outside the live smoke.

Local lint, type checking, the production build, 38 unit tests, 51 API integration tests and 16 browser tests passed. The existing two Zod annotation warnings remain. Vercel lists `AI_API_KEY` as a Production Secret. [Public demo](https://leadforge-ai-coral.vercel.app) · [Live deployment configuration](vercel-portfolio.md#enable-live-gemini-in-production)

## Final portfolio release and Reports routing

December 10, 2026. The previous public release reproduced HTTP 422 on `/reports/analytics` and `/reports/export` with and without filters. The Vercel rewrite added `__lf_path` and `path` to the query object. The release uses a Vercel request-path transform to pass the route to Express. The Reports schema still rejects unrecognized keys, including either former routing key when a caller supplies it, and rejects repeated currency values. [Request path transforms](https://vercel.com/docs/project-configuration/vercel-json#request-path-transform)

The protected Vercel candidate loaded Reports on desktop and mobile. Its USD and EUR filters returned separate totals. Moving the reporting end date back one day excluded the temporary EUR deal. The EUR 1,250 pipeline produced a EUR 375 December 2026 weighted estimate, and the downloaded CSV contained that estimate and the chosen filters. A visitor from the second workspace received HTTP 404 for the first workspace's analytics, export, forecast defaults, and deal. The temporary staged access credential was revoked after testing.

The integration suite now covers strict filters on both analytics and export. Several interrupted runs left queued workspace erasure rows in the disposable regression database, which blocked its next privacy test. The test cleanup now removes queued erasure fixtures before deleting their workspace. The local application, active soak, and hosted Supabase project were outside that cleanup.

Local release checks passed lint, type checking, Vercel's configuration schema, the production build, 38 unit tests, 49 API integration tests, and 16 desktop and mobile Chromium tests.

December 11, 2026. Vercel deployed `f601dea` from GitHub main to the public Hobby project. Two fresh browser sessions entered the demo and remained isolated. The production smoke repeated the date and currency filters, EUR 375 forecast, CSV content checks, rejection of unrecognized and repeated query fields, and cross-workspace denials. A sample qualification completed through Vercel Queues. The API was ready, the internal Express entrypoint returned HTTP 404 when called directly, and the Cron hook required authorization. The existing Supabase Free project and active Cron schedule served the release. [Public portfolio demo](https://leadforge-ai-coral.vercel.app)

The release retains the patch from `766d919`. The two remaining moderate npm audit entries are `minimatch@10.2.6` and its parent `@vercel/queue`. The affected glob operation is limited to the SDK's local configuration discovery, and the SDK has no call to the affected escape operation. Patched `minimatch` versions are outside the SDK's declared 10.x range. See [the dependency audit](#vercel-queue-sdk-dependency-audit) for the advisory details and mitigation.

## Vercel Queue SDK dependency audit

December 10, 2026. `npm audit` initially reported five entries, with three high and two moderate. Those entries trace to three advisories across two leaf packages. The remaining package names in the audit are parents in the same dependency chains.

| Advisory | Installed path before the update | Reachability and disposition |
| --- | --- | --- |
| [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5), high, excessive memory use in collection validation | `@vercel/queue@0.12.0` → `@vercel/oidc@3.8.10` → `@vercel/cli-config@0.3.1` → `zod@4.1.11` | The queue producer uses OIDC at runtime. Valid platform tokens are read from Vercel's request context or environment. The affected CLI configuration parser reads local settings during credential refresh, with no LeadForge HTTP input reaching it. The override upgrades only the queue chain to `@vercel/cli-config@0.3.8`, which resolves to the already installed `zod@4.6.7`. This clears all three high audit entries. |
| [GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249), moderate, glob processing can consume excessive resources | `@vercel/queue@0.12.0` → `minimatch@10.2.6` | The SDK calls `minimatch()` in local queue route discovery against `vercel.json` function paths. This runs only in development without a Vercel deployment ID. The call uses the default optimization level of one, and the advisory describes the affected path at level two or higher. The fix starts at `11.0.1`. |
| [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4), moderate, escaped patterns can match unintended input | Same `minimatch@10.2.6` dependency | The Queue SDK has no `minimatch.escape()` call. Production queue publishers also use a fixed topic and fixed payload. The fix starts at `11.0.8`. |

Both regular and production-only npm audits report two moderate entries after a clean install. The entries are `minimatch` and its parent `@vercel/queue`. The SDK currently declares `minimatch: ^10.2.4`, and npm has no patched version in that range. Keep the route patterns checked in and outside visitor input. Update the SDK when it supports a fixed version, or use a vendor-supported 10.x backport if published. The audit's forced SDK downgrade was avoided.

Verification passed lint, type checking, the Vercel production build, 38 unit tests, 49 API integration tests, 16 Chromium tests, and the separate Docker hosted-role and demo rehearsal. The AI holdout passed 36 sample cases and three mocked checks. A protected Vercel candidate passed workspace isolation in two browser contexts, private PDF upload and citation, real queue qualification, an authenticated Cron wake-up, simulated delivery, CRM conversion, opt-out enforcement, and document deletion. The public alias continued serving the existing release, and the temporary test credential was revoked.

## Public Vercel Hobby release

December 10, 2026. The deployed React app, Express API, and queue consumer use the attached Supabase Free project. The production alias returned HTTP 200 for the frontend, readiness, and OpenAPI. Vercel packaged and ran the three Node.js 24 Functions in `bom1`. Public sign-up and anonymous Supabase Auth remain disabled. [Public portfolio demo](https://leadforge-ai-coral.vercel.app)

| Production check | Observed result |
| --- | --- |
| Independent desktop and mobile visitors | Both entered the interactive demo and received different workspaces. Mobile refresh preserved the session. Cross-workspace CRM reads returned HTTP 404. |
| Real queue delivery | A sample qualification completed in about 2.3 seconds with Cron still disabled. Worker logs confirmed delivery in `bom1`. A subsequent qualification in the browser rehearsal completed in about 6.1 seconds. These are individual observations. |
| Recovery without a producer notification | Supabase Cron sent the authorized recovery request and received HTTP 202. A deliberately interrupted synthetic qualification completed in 38 seconds, on attempt two, with one result. The active Cron job checks once per minute. |
| Private document upload | The desktop browser sent a 5,243,773-byte PDF to the private Supabase bucket. The worker indexed it and the browser opened the page 2 citation. Anonymous Storage access, foreign-workspace Storage access, and foreign-workspace citation access were denied. |
| CRM workflow | Imported a lead, reviewed sample qualification, generated and approved a sample draft, recorded simulated delivery, won the deal, completed a follow-up, and confirmed an opt-out. The automation completed and a later delivery attempt was blocked. The PDF was removed, and only its workspace's browser showed the won deal. |

Production testing found three deployment-specific issues. The API needed bundled Node entrypoints, grouped queue messages needed a short delay to include writes across their window, and the worker needed the native PDF dependency and package-relative asset paths. The release includes those fixes. The Vercel and Supabase secrets remain server-side and outside Git. The hosted build and local 38-test unit run passed. The production dependency audit still reports advisories in the Vercel Queue SDK dependency tree. [Deployment configuration](vercel-portfolio.md)

## Vercel Hobby and Supabase Free portfolio rehearsal

December 10, 2026. Lint, type checking, and the Vite production build passed. The Docker regression run passed **103 tests**, with 38 unit tests, 49 API integration tests, and 16 Chromium desktop and phone tests. Vite still emitted the two existing upstream Zod annotation warnings.

The hosted PostgreSQL, Auth and private Storage checks used the existing `abkriggtyhbxbhkegbjl` project. The Express API and worker ran locally in Vercel runtime mode, with the rehearsal invoking the same worker that the queue consumer uses. All records created for the rehearsal were synthetic and had a 15-minute lifetime.

| Check | Observed result |
| --- | --- |
| Migrations and role policy | Applied migrations 016 and 017. Confirmed the worker lease table, workspace-scoped upload reservation policy, and the restricted grant needed for document finalization. |
| Workspace isolation | Two authenticated visitors received different workspaces. Cross-workspace CRM reads and Storage uploads were denied, and the second visitor could not retrieve the first visitor's PDF passages. |
| Private file transfer | Supabase accepted a 5,243,773-byte PDF directly. Repeated completion retained the same document, indexing produced a page 2 citation, and deletion removed the document from the workspace. |
| Durable job recovery | Repeated and overlapping worker invocations recovered an interrupted qualification from PostgreSQL on the second recorded attempt. The job produced one qualification result. |
| Demo CRM workflow | Lead import, sample qualification, review, draft approval, simulated delivery, won stage, follow-up, opt-out enforcement, and an automation action passed with hosted data. |
| Scheduled recovery SQL | The Cron function compiled in a rolled-back rehearsal with `pg_cron` and `pg_net` available. The live schedule awaits the Vercel production URL and matching Vault configuration. |

The full local Vercel CLI build encountered a Windows symlink permission error in the CLI's builder cache. Running Vercel's Node builder directly packaged all three Node.js 24 Functions and included the OpenAPI, demo, and PDF extraction assets. A separate smoke test exercised the API rewrite, readiness, OpenAPI, and rejection of an unauthorized Cron request. The independent Docker soak continued writing samples during the rehearsal. [Deployment and final acceptance steps](vercel-portfolio.md)

## Render Free portfolio rehearsal

December 10, 2026. The root Render Blueprint and `vercel.json` passed provider JSON Schema validation. The Blueprint defines one Free Web Service and one private Free Key Value instance. The frontend build, the precompiled backend build, lint, type checking, all 38 unit tests, all 49 API integration tests, and all 16 Chromium desktop and phone tests passed. Vite still reported the existing upstream Zod annotation warnings.

The constrained rehearsal used the production frontend on a separate origin, Linux Docker at 0.1 CPU and 512 MiB for the API and worker together, Redis configured for 25 MiB with persistence disabled, and disposable Supabase Auth, PostgreSQL with pgvector, and private Storage. The separate reviewer worker was stopped before the public-cohort restart checks. A mocked initial HTTP 503 exercised the frontend wake-up message and safe configuration retry.

| Constrained check | Observed result |
| --- | --- |
| Memory | Combined service peak **170.3 MiB of 512 MiB** (33.3%), including the local dependency relay. Redis peak **2.1 MiB of 25 MiB**. No out-of-memory kills. |
| Orderly service restart | A queued qualification survived the restart and completed **35.1 seconds** after the restart was requested. PostgreSQL held one qualification and one successful usage record. |
| Forced service stop and Key Value restart | A draft was active when the container was killed. The queue entry was absent after Redis restarted. PostgreSQL retained the in-flight job and redispatched it after the approximately two-minute stale-entry window. Recovery completed **116.9 seconds** after the application restart was requested, with one draft and one successful usage record. |
| Full demo journey | Two independent desktop and phone sessions confirmed sign-in, refresh, isolated workspaces and document citations, admission limits, CRM conversion, follow-up completion, sample qualification and drafting, approved simulated delivery, opt-out enforcement, automation editing, and expiry with private Storage and Auth cleanup. API and row-level isolation checks passed. |

The first CPU-constrained smoke exposed slow startup during runtime TypeScript compilation. The release now compiles the backend in the build step. The final local run also used a fresh Redis connection after restart and recycled stale Windows Docker relay connections to reproduce service interruption without restarting the Docker engine.

The [deployment guide](public-portfolio.md) records setup commands, free-tier budgets, and the hosted verification steps. The actual Render account setup, natural 15-minute sleep, public Vercel URL, provider network and TLS, and hosted resource metrics remain pending. The independent local soak continued running.

## Oracle deployment packaging

December 10, 2026. The Oracle Compose configuration passed validation with only Caddy publishing TCP ports 80 and 443. The amd64 runtime image built from the locked dependencies. The packaged API returned HTTP 200 for liveness and reported public hosted demo mode, and the packaged worker started. Caddy forwarded both requests over local HTTPS using a localhost certificate. A test Redis key survived a container restart with append-only persistence enabled.

The packaging smoke used disposable Docker containers and placeholder Supabase endpoints. Readiness returned HTTP 503 with the unavailable database as expected. Native ARM64 startup, Oracle capacity, public certificate issuance, Supabase connectivity, and the two-session workflow on the final Vercel URL remain pending. The independent local soak continued running.

The 103-test source release passed GitHub Actions with 38 unit, 49 API integration, and 16 Playwright tests. The 38 unit tests also passed in the checkout with the Oracle deployment files. [GitHub Actions run](https://github.com/UmarAbdullah2124/leadforge-ai/actions/runs/48390573693)

## Local demo rebrand

December 9, 2026. Port 5173 served Vite from `D:\LeadFlow`. The updated sign-in page showed a single **Explore interactive demo** entry in Chrome at 1440 px and 390 px. Keyboard activation signed into Demo Agency at both widths.

The local seed updated the original synthetic workspace and the three synthetic Auth and CRM profiles in place. The workspace and account IDs were preserved along with 24 leads, 10 deals, and seven tasks. The separate Second Studio account and workspace kept their IDs and test records and can be accessed through the standard sign-in form. The ongoing soak uses its own source snapshot and Docker stack.

Lint, type checking, the production build, 18 unit tests, and all 16 desktop and phone browser tests passed. Reseeding kept one Demo Agency workspace and one Second Studio workspace.

## Initial local verification

Verified on Windows on November 24, 2026 with Node.js 24, Docker Desktop and Chromium. The brief was read and its screenshots on pages 1 and 3–7 were compared with desktop, tablet and phone captures.

| Check | Result |
| --- | --- |
| `docker compose up -d --wait`, `npm.cmd run db:migrate`, `npm.cmd run db:seed` | Passed on a fresh local stack. The migrations and seed also passed on a repeat run. |
| `npm.cmd run lint`, `npm.cmd run typecheck`, `npm.cmd run build` | Passed. Vite reported a bundle-size advisory and ignored two upstream Zod annotations. |
| `npm.cmd test` | 2 scoring tests passed. |
| `npm.cmd run test:api` | 9 tests passed against Express, Supabase Auth, PostgreSQL and the local worker. Coverage included row-level security, role checks, CSV preview and concurrent import, stage conflicts, approval and opt-out rules, Mailpit signup and password reset, document citations, and automation history. |
| `npm.cmd run test:e2e` | 4 Playwright tests passed. The sales journey and Second Studio sign-in ran at 1440 × 900 and 390 × 844. The overview was also checked at 768 × 900. |
| Built application smoke test | Express served the production bundle. Chromium signed in and displayed the seeded dashboard totals. |

The original Demo Agency fixture returned seven open deals worth $114,500, two won deals worth $36,500, a 67% win rate, five conversions from 12 acquired leads, three overdue tasks and two due today. Horizon scored 84 with five evidenced factors. The Meridian sample produced one ready, one duplicate and one invalid row. Meridian scored 77 with four evidenced factors. Closing the $6,000 Meridian deal raised won revenue to $42,500 in the test workspace. Completing its follow-up restored the overdue total to three.

The responsive checks exercised the CSV dialog, evidence links, focus restoration, version approval, keyboard stage selection, and the narrow lead profile. The 390 px CSV layout was adjusted so the result badges and explanations fit. Browser captures are saved under `test-results`.

## Integration scope

The November 24 checks used local Supabase Auth, sample AI, simulated email delivery, and PostgreSQL full-text search over TXT and Markdown sources. The Week 7 results below cover the later Storage and pgvector implementation. Gmail, Google Calendar, and live outreach still require provider adapters.


## Hosted demo rehearsal

Verified locally on November 25, 2026. No Render resources or hosted Supabase project were created for this rehearsal.

| Check | Result |
| --- | --- |
| Render Blueprint | Validated against Render's public JSON Schema. Render workspace-specific validation is pending. |
| Local regression | Lint, type checking, Vite production build, 2 unit tests, 9 API integration tests and 4 Playwright tests passed. The existing Docker demo was migrated and seeded again. |
| Hosted-mode sign-in | The production bundle served through Express accepted the operator-created reviewer. Public Auth signup was denied, the signup and local-demo buttons were absent, and an account without a provisioned workspace had no workspace access. |
| Hosted-mode sales workflow | The separate Docker rehearsal used the restricted API and worker logins. Browser sign-in and the four dashboard totals passed. The authenticated HTTP flow covered CSV preview and import, worker qualification and drafting, version approval, simulated delivery, deal conversion and stage changes, and overdue task completion. |
| Hosted-mode isolation | Both reviewers started with $36,500 won. Reviewer A reached $42,500 while reviewer B's totals and import preview stayed at their original values. The API denied cross-workspace reads and writes. PostgreSQL row-level security returned only reviewer B's rows when using B's identity. Re-provisioning A preserved A's changes. |

The rehearsal used local GoTrue, PostgreSQL and Redis in a disposable Docker project. Hosted verification still covers the real Supabase project and session-pooler TLS, the scoped login grants, Render health and worker restarts, and the two-reviewer acceptance check on the final URL. The deployment steps and environment variables are in [Hosted demo](hosted-demo.md).


## Local first-user walkthrough

On November 25, 2026, a fresh Demo Agency fixture was used to replay the workflow without changing the original demo workspace. The first pass reproduced missing import feedback when starting from **Add lead**, a disabled approval button with no way to record unknown outreach permission, and a deal dialog with no link to a newly created follow-up.

The Demo Agency overview now includes **Try the demo workflow**. Both import paths show confirmation and link to the new lead. A repeated sample preview links to Meridian and creates no duplicate. Email approval explains unknown permission and accepts an explicit choice in the review dialog. Approval still blocks opted-out contacts, and a stale permission edit returns a conflict. Deal closure explains the required reason, and a created follow-up opens in a focused Tasks view with a visible completion action.

Lint, the production build with type checking, 2 unit tests, 9 API integration tests, and 4 Playwright tests passed. The 1440 x 900 and 390 x 844 browser runs covered the two import paths, the repeated sample preview, Meridian's score of 77, version approval and reapproval, simulated delivery, three stage moves, and persisted follow-up completion. The edited test workspace returned $42,500 in won revenue and three overdue tasks. The local app remained in demo mode.

## Milestone 01 audit

Verified locally on Windows on November 25, 2026 against the Foundation exit criteria in the build brief. Sign-in, workspace switching, API and PostgreSQL row-level isolation, and local startup all passed. The desktop and phone workflows used fresh synthetic Demo Agency workspaces. The saved workspace showed five conversions from 18 leads (28%), which matched its database records and CSV export. The fresh workspace showed five from 12 (42%), $114,500 open, $36,500 won, and three overdue tasks.

| Core CRM feature | Status | Coverage |
| --- | --- | --- |
| Sign-in, workspace switching, roles, invites, and audit history | Verified with fixes | Demo Agency and Second Studio sign-in and workspace selection, role restrictions, wrong-address and one-use invitation checks, removal, and denial of cross-workspace reads and writes at the API and PostgreSQL layers. |
| Dashboard and reports | Verified | Seed totals, persisted totals after closing a deal and completing a task, and the saved workspace's Reports CSV content. |
| Leads, CSV import, and qualification | Verified for the sales flow | Two import entry points, preview of ready, duplicate, and invalid rows, repeat and concurrent import, and reviewable scoring evidence. Meridian scored 77 and the seeded Horizon lead scored 84. |
| Outreach drafts and email | Simulated and verified | Labeled AI sample draft, explicit outreach permission, version approval and reapproval, and one simulated delivery. |
| Deal pipeline and follow-up tasks | Verified with fixes | Qualified lead conversion, stage moves and history, closing the $6,000 deal, creating a follow-up, and completion persisted after reload. Won revenue reached $42,500 and overdue tasks returned to three. |
| Contacts, companies, and manual inbox | Spot-checked | Opened each list and its entry dialog. Directory edits and manual conversation saves were outside the replay. |
| Gmail, Google Calendar, and live providers | Outside local verification | Local AI and email used sample output and simulated delivery throughout. |

Removing a member now expires their outstanding invitations and leaves their leads, deals, tasks, and history visible to authorized staff. Running the local seed again preserves revoked memberships. The regression tests verify both the denied access and the remaining team's ability to complete an affected follow-up. Docker startup and frontend files required no changes.

| Windows command | Result |
| --- | --- |
| `docker compose up -d --wait` and `npm.cmd run db:migrate` | Passed. PostgreSQL, Supabase Auth, Redis, and Mailpit came up. |
| `npm.cmd run dev` | Passed. Reused the healthy local stack at `http://localhost:5173`. The API health endpoint returned `ok`. |
| `npm.cmd run lint`, `npm.cmd run typecheck`, and `npm.cmd run build` | Passed. The production build reported the existing bundle-size and upstream Zod advisories. |
| `npm.cmd test` and `npm.cmd run test:api` | 2 of 2 scoring tests and 12 of 12 API integration tests passed, including the three new membership regressions. |
| `npm.cmd run test:e2e` | 4 of 4 Chromium checks passed at 1440 x 900 and 390 x 844, with a 768 x 900 overview check. |
| `npm.cmd run test:hosted-demo` | Passed in a separate disposable local Docker project. Covered fresh migrations, the production bundle, restricted API and worker database roles, and two independent reviewer workspaces. |

The browser commands used `$env:PLAYWRIGHT_CHROMIUM_EXECUTABLE='C:/Program Files/Google/Chrome/Application/chrome.exe'`. A separate read-only Chromium check opened Contacts, Companies, Inbox, and Reports and downloaded the Reports CSV. The checks left the saved Demo Agency records intact.

## Week 6 conversation intelligence and outreach opt-out

Verified on December 8, 2026 with the local Windows Docker stack, the existing sample AI configuration, and simulated email. Migration `005_outreach_opt_out.sql` applied to the existing local database and to the fresh database used for the hosted-mode rehearsal.

| Check | Result |
| --- | --- |
| Lint, type checking, and production build | Passed. The build reported the existing bundle-size and upstream Zod advisories. |
| Unit tests | 14 passed. Coverage includes direct opt-out phrasing, ordinary replies, negation, and quoted reply history. |
| API integration tests | 15 passed. Confirming requires an incoming opt-out quote, explicit confirmation, and access to the lead. An assigned representative can confirm, while unassigned and cross-workspace callers are denied. Concurrent confirmations and repeat replies create one timeline entry, one audit entry, and one automation event. |
| Delivery suppression | Verified. The delivery endpoint checks the current contact row under lock. An approved draft and a delivery request already waiting on a concurrent opt-out were both blocked. The approval remained in history and no delivery was recorded for either attempt. PostgreSQL rejected attempts to restore permission through contact and lead edits. |
| Playwright | 4 passed across desktop and phone. The existing CRM journey and workspace isolation passed. The new steps covered canceling confirmation, confirming the opt-out, reopening the inbox message after refresh, checking both profile indicators and the timeline, and seeing a blocked approved draft. The deal stage picker now waits for a move to finish before accepting the next selection. |
| Hosted-mode rehearsal | Passed in a separate disposable local Docker project with the production bundle, fresh migrations, restricted database roles, and two reviewer workspaces. |

The inbox recommendation uses direct English opt-out phrases and shows the matching text for review. Local simulated delivery runs synchronously, so suppression applies when a delivery request reaches the contact check. The queue handles AI jobs. Live provider delivery and hosted staging validation remain outside these local checks.

## Week 7 knowledge base and retrieval

Verified on December 8, 2026 with Docker, PostgreSQL 16, pgvector 0.8.7, local Supabase Auth and Storage, Redis, sample AI, and simulated email. Migration `006_knowledge_retrieval.sql` applied to the existing PostgreSQL volume and to the fresh rehearsal database. The existing database and its PostgreSQL image both reported collation version 2.41 after the upgrade. Running the migration command again succeeded.

| Check | Result |
| --- | --- |
| Lint, type checking, production build | Passed. The existing Vite bundle-size and upstream Zod annotation advisories remain. |
| Unit tests | 18 passed. Week 7 fixtures verified text extraction from both pages of a PDF, overlapping chunks, evidence validation, and the request and response contract for 384-dimensional embeddings. |
| API integration tests | 18 passed. A PDF and Markdown price list in two separate workspaces returned distinct amounts and citations. Direct reads of another tenant's original and embeddings were denied. Staff-only documents were excluded from representative search and all outreach drafts. |
| Indexing and deletion | Concurrent identical uploads reused the same record. A worker recovered an expired claim, an HTTP 503 embedding fixture produced a retryable failure, and retry and reindex completed without duplicate passages. Removal immediately suppressed retrieval and then removed the Storage object and indexed rows. |
| Playwright | 6 passed across desktop and phone. The knowledge checks uploaded a PDF, searched its passages, opened its page citation from an assistant answer, and removed the document. The existing CRM and workspace isolation journeys passed. |
| Hosted-mode rehearsal | Passed in a disposable local Docker project. The restricted roles indexed, cited, and removed a private document and denied its retrieval in the other reviewer workspace. The sales workflow also passed. |

Storage and pgvector were exercised in real local containers. The embeddings used deterministic sample vectors and mocked OpenAI-compatible success and failure responses. Live embedding and chat providers and external hosting were outside the verification scope. Scanned PDFs require prior OCR, and encrypted PDFs require an unlocked source. Legacy indexed text remains searchable and moves to Storage when reindexed.

## Week 8 CRM assistant and tool calling

Verified on December 8, 2026 against local Docker with sample AI and simulated delivery. Migration `007_crm_assistant.sql` applied on the existing database and on the fresh rehearsal database. Running migrations again succeeded.

| Check | Result |
| --- | --- |
| Lint, type checking, production build | Passed. The existing Vite bundle-size and upstream Zod annotation advisories remain. |
| Unit tests | 18 passed. Coverage included qualification, reply evidence, PDF extraction, and embedding fixtures. |
| API integration tests | 24 passed. The assistant's pipeline amounts matched SQL totals for two currencies, and representative totals matched assigned records. Lead facts, conversation history, and overdue tasks came from workspace records. |
| Assistant actions | Passed. The four suggestion types were exercised. Explicit confirmation created one task and one audit event across concurrent requests. Rejection, stale lead and deal versions, and reassignment blocked changes. Draft confirmation queued one worker job and the draft job completed. |
| Tool and citation security | Passed. A mocked provider tried an unknown SQL tool, a workspace override, an invented lead ID, an extra call, and an injected task proposal. Only eligible read results appeared and the injected task was never created. Private conversation history, document revocation, and cross-workspace access were also verified. |
| Playwright | 8 passed across desktop and phone. The new checks covered pipeline citations, canceling and confirming the task suggestion, rejecting a lead edit, seeing the confirmation after refresh, and opening the saved task. The CRM and knowledge-base journeys also passed. |
| Hosted-mode rehearsal | Passed in a disposable local Docker project. The restricted API returned fixture pipeline totals and private assistant history. Storage, knowledge citations, the sales workflow, and reviewer isolation also passed. |

The assistant's deterministic sample planner worked offline. The tool-calling test used a mocked OpenAI-compatible response. A live model's tool selection, wording coverage, and retrieval quality remain unverified. The current assistant shows the latest 20 turns per member and workspace.

## Week 9 advanced workflow automation

Verified on December 8, 2026 with the local Docker stack, sample AI, and simulated delivery. Migration `008_workflow_automation.sql` applied to the existing database and the fresh rehearsal database. A repeat migration run succeeded.

| Check | Result |
| --- | --- |
| Lint, type checking, production build | Passed. The existing Vite bundle-size and upstream Zod annotation advisories remain. |
| Unit and API tests | 18 unit tests and 29 API integration tests passed. Workflow cases covered all six triggers, condition validation, version history, owner and representative roles, and workspace isolation. |
| Idempotency, retries, and recovery | Replaying a processed qualification event through concurrent dispatchers produced one follow-up. A fixture disconnected a database session after provisional writes, and the worker recovered the committed pending action. A failed step made three attempts with exponential backoff, then succeeded after an owner retry. Its completed siblings each ran once. A queued action from a disabled rule was skipped. |
| Recursive events and human review | A workflow-created due task produced a reminder without spawning another task. A lead update stayed pending in the assigned representative's assistant until that representative confirmed it. |
| Draft and opt-out rules | A direct proposal request queued a draft with no approval. A quoted request generated no draft. Simulated delivery required the existing approval and recipient checks. After a confirmed opt-out, delivery was blocked, the approved version received a suppression record, and later automated drafting was skipped. |
| Playwright | 10 passed across desktop and phone. The new browser flow saved an example, reviewed the triggering task and action result, disabled the rule, and checked its version history. The CRM, assistant, and RAG journeys also passed. |
| Hosted-mode rehearsal | Passed in a disposable local Docker project. The restricted worker posted a notification, created an assigned task, queued and generated an unapproved draft, and saved a pending assistant recommendation from one analyzed reply. Workspace isolation and the existing sales workflow passed. |

Proposal request detection uses direct English phrasing. The first set of automated review suggestions covers lead timeline, requirements, and objections. Suppression applies to approved drafts in the synchronous simulated delivery flow. Live providers, a live delivery queue, and long-running staging recovery were outside these local checks.

## Week 10 Gmail and Google Calendar

Verified on December 9, 2026 with Docker, local Supabase Auth and Storage, PostgreSQL, Redis, sample AI, and simulated email. Migration `009_google_integrations.sql` ran on the existing local database and on a fresh Docker rehearsal database. Running migrations again succeeded.

| Check | Result |
| --- | --- |
| Lint, type checking, production build | Passed. Vite reported the existing bundle-size advisory and two Zod annotation warnings. |
| Unit and API integration | 18 unit tests and 35 API integration tests passed. The API suite used real local authentication, PostgreSQL constraints and RLS, and the existing CRM and AI workers. Six Google integration tests used mocked Google HTTP responses. |
| OAuth and workspace isolation | Verified server-side scope selection, PKCE, callback input, state expiration and replay, owner-only access, encrypted credential storage, token refresh, revoked grants, and disconnect. Representative and cross-workspace calls were denied. |
| Gmail import and analysis | Verified recovery of an expired sync lease, Gmail history pagination state, duplicate message handling, stale history fallback, original MIME and timestamps, automatic and manual CRM linking, proposal automation, and reviewable opt-out recommendations. |
| Gmail delivery | Verified explicit live-send confirmation, exact approval, rejection of modified or unapproved versions, queued opt-out suppression, and one provider call across repeated requests. Provider errors and expired send leases remained uncertain. Reconciliation verified the original Message-ID in Sent. |
| Calendar | Verified confirmation, time zone and offset validation, idempotent creation, event updates and cancellation, role restrictions, and the invitation gate. A mocked lost response recovered by reading the existing event without sending invitations again. |
| Playwright | 12 passed across desktop and phone using installed Chrome. The Google browser fixtures verified status and sync history, the Calendar confirmation form, and plain-text display of incoming mail. The CRM, assistant, RAG, and automation journeys passed. |
| Hosted-mode rehearsal | Passed against a disposable local Docker project using installed Chrome. The restricted sign-in, sales workflow, and reviewer isolation passed. |

Google credentials were replaced by test fixtures. Verification sent zero real messages or invitations. Live account consent, actual Gmail delivery, and Google attendee notifications require the dedicated test account and server settings documented in the README. [Local Google setup](../../README.md#gmail-and-google-calendar)

## Week 11 analytics and hardening

Verified on December 9, 2026 with PostgreSQL 16 and pgvector, local Supabase Auth and Storage, Redis, sample AI, and simulated email. Migrations `010_analytics_and_operations.sql` and `011_scoped_read_performance.sql` ran on the current database and the disposable rehearsal database.

| Check | Result |
| --- | --- |
| Lint, type checking, and production build | Passed. Route splitting reduced the main bundle from 554.39 kB to 410.27 kB minified. The Vite large-chunk warning cleared. Rollup still removed two upstream Zod optimization annotations. |
| Unit and API tests | 18 unit tests and 40 API integration tests passed. Deterministic fixtures verified mixed currencies, historical closures and reopening, conversion, aging, follow-ups, estimate totals, filter scope, and audited forecast overrides and exports. |
| Security and reliability | Denied cross-workspace reports, exports, quota operations, and direct usage reads. Denied representative exports and team metrics. Escaped spreadsheet formula values. Tested bounded quota reservation under simultaneous users, mocked usage and costs, rejected provider requests, expired Google credentials, and a stale AI job missing from Redis. Existing assistant, workflow, RAG, opt-out, and Google regressions passed. |
| Browser | 14 desktop and phone tests passed using installed Chrome. Reports covered keyboard filter submission, focus restoration after closing a dialog, CSV download, and responsive width. Existing sales, workspace isolation, knowledge, assistant, automation, Gmail, and Calendar flows passed. |
| Restricted hosted-mode rehearsal | Passed in a local disposable Docker project. The production bundle served correctly. Reviewer isolation, CRM, knowledge, assistant, and background workflows worked under separate restricted API and worker roles. |
| Database restore | The disposable custom-format dump restored ten Auth users, 10,000 leads, 2,500 deals, 1,000 tasks, eleven migrations, and pgvector. The lead checksum matched. The restored owner session saw its 1,000 leads under RLS. |
| Worker process interruption | The disposable worker was stopped after 19 of 200 jobs had completed. After restart, all 200 completed with exactly 200 qualifications. Recovery and backlog drain took 61.7 seconds, including BullMQ stalled-job detection. |

### Local performance

The rehearsal used a Windows host with an Intel i5-1135G7, eight logical processors, 16 GiB RAM, and Node 24.16.0. Docker ran ten tenants with 1,000 leads, 250 deals and 100 tasks per tenant. Twenty concurrent virtual users sent authenticated requests over loopback. Each read used 240 measured requests after warm-up. The job benchmark measured 200 acknowledgements while the worker processed jobs in sample mode. The baseline was recorded before the indexed lead-page and RLS changes.

| Operation | Baseline p95 | First post-change p95 | Repeat p50 | Repeat p95 | Errors |
| --- | ---: | ---: | ---: | ---: | ---: |
| CRM lead page | 837.0 ms | 266.2 ms | 131.0 ms | 283.8 ms | 0 |
| Analytics | 1,082.1 ms | 632.3 ms | 224.8 ms | 448.0 ms | 0 |
| Qualification acknowledgement | 293.3 ms | 510.2 ms | 142.5 ms | 266.0 ms | 0 |

The analytics plan used the deal stage history index and took 29.6–45.1 ms SQL execution in the post-change runs, compared with 150.1 ms on the baseline. HTTP analytics p95 crossed the guide's proposed 500 ms threshold between runs. Qualification acknowledgement p95 stayed below one second across the measured runs. The 48-hour staging soak and capacity validation are pending.

### AI evaluation

Run `npm.cmd run eval:ai` against the fixed [synthetic holdout](fixtures/reply-evaluation.json). Sample mode returned 36 of 36 valid reply outputs and 36 of 36 valid qualification outputs. All 17 emitted reply quotes matched the input text. The four reply fields matched 141 of 144 labels, including nulls. Exact extraction of labeled positive fields was 17 of 17 for precision and 17 of 20 for recall. Opt-out classification matched all 36 cases. The exact budget accuracy on ten explicit-budget cases was 80%, below the guide's suggested 90% threshold. B08 combined a budget and date in one sentence. B09 gave an approved amount without a budget keyword. C04 gave both an initial and a corrected amount. The extractor abstained in all three cases.

The mocked-provider run passed three checks for valid evidence, fabricated quote filtering, and schema rejection. The fixture grounding metric measures literal quote overlap. Semantic entailment, real-world accuracy, live costs, and actual delivery require separate verification.

### Security findings and Week 12 work

Raw API and worker exceptions previously reached the console. Structured logs now keep allowlisted fields with error codes. Raw document parsing now follows workspace authorization. AI provider response parsing has byte limits. Quoted replies and common instruction-shaped lines are excluded from reply extraction. Existing Gmail AES-256-GCM credentials remain server-side and the delivery paths recheck approval and opt-out state. The regression suite passed its isolation and authorization checks.

Before private beta, rehearse staging deployment and CI, run the 48-hour mixed workload and provider failure soak, investigate analytics tail latency, and broaden assistive-technology checks. Define account export, deletion, data retention, and backup policies using the documented data lifecycle. Rehearse full database plus Storage recovery with production-style secrets. Complete controlled provider smoke tests only with authorized test accounts. Finish the demo script and release checklist, and collect beta feedback.

## Week 12 local release evaluation

Reviewed the Week 1–11 guide milestones against their code, migrations and regression tests. The local rubric score is **92/100**. The review distinguishes the local release from pending staged and live-provider gates. [Full audit, rubric and checklist](release.md)

| Requirement | Local evidence |
| --- | --- |
| Account and workspace privacy | Verified own-account export, owner-only workspace export, cross-tenant denial, typed confirmation, and a sole-owner handoff. Deletion invalidated access, removed the private original and vectors, swept an unreferenced workspace object and removed pending jobs. A different workspace's original stayed readable to its owner. Shared CRM data survived account erasure under the successor owner. |
| Data retention | Previewed the bounded local retention command against the active stack. The runbook specifies separate policies for invitations, states, receipts, durable CRM records, and backups. |
| Recovery | Restored all 13 migrations, ten Auth users, 10,000 leads, 2,500 deals, 1,000 tasks, two private originals and their vectors. The tenant could see its own 1,000 leads and one vector, and an unprivileged direct request for private bytes was denied. The restored worker finished the pending job once. |
| Worker interruption | Stopped the disposable process with work pending and restarted it. All 200 jobs completed with 200 output rows in 62.7 seconds including stalled-job detection. |
| Browser and accessibility | All 16 desktop and phone tests passed on installed Chrome. Checks covered twelve primary routes, startup error recovery, responsive width, keyboard access to the Kanban stage selector, and focus return from a dialog. |
| Dependency and build review | Updated the CSV parser and test-toolchain dependencies flagged by the registry. The final npm audit reported zero advisories. Rollup still strips two misplaced optimization comments in Zod 4.6.7. Zod and its runtime validation were left unchanged. [CSV parser advisory](https://github.com/advisories/GHSA-8cw4-87c7-c6xx) |
| Fresh install | A source-only snapshot with the patched npm lockfile passed `npm ci`, the production build, and 18 unit tests. A fresh sandbox applied all migrations and started the API and worker. |
| API integration | 42 tests passed with two workers on the local stack. The suite covered account and workspace erasure and the existing CRM, RLS, assistant, workflow, RAG, and integration safeguards. |
| Restricted hosted-mode rehearsal | Passed with a disposable local Docker project and installed Chrome. The GitHub Actions definition is ready for a repository runner. |

### Performance and restore timing

The same local Windows host used 10 synthetic workspaces with 1,000 leads, 250 deals, and 100 tasks per workspace. The two benchmark runs used a fresh Docker project, 20 concurrent clients, 240 authenticated requests per read check after warm-up, and 200 acknowledgement requests with the sample worker active.

| Operation | Run 1 p95 | Run 2 p95 | Errors |
| --- | ---: | ---: | ---: |
| CRM lead page | 359.5 ms | 344.8 ms | 0 |
| Analytics | 401.4 ms | 297.1 ms | 0 |
| Qualification acknowledgement | 390.8 ms | 482.8 ms | 0 |

The analytics plan used the workspace membership and stage-history indexes. Its two SQL execution samples were 22.3 ms and 27.1 ms, with 1,586 shared buffer hits versus 5,762 in the Week 11 plan. Workspace membership lists are now resolved once per statement on scoped reads, with the same assignment checks on writes. Both standalone benchmark runs met the local 500 ms read target. The soak separately records mixed-request latency and may see higher tails under host contention. The combined restore took 10.0 seconds from database restore to all recovery checks, including completing the pending job. Backup plus verified restore took 11.1 seconds.

### AI evaluation

The Week 11 regression set passed all 36 reply schemas and 10 of 10 explicit-budget extractions. The separate [Week 12 holdout](fixtures/reply-evaluation-holdout.json) passed 36 of 36 schemas and 12 of 12 explicit-budget extractions. All 24 emitted holdout quotes matched literal text and all 144 labeled reply fields matched. The evaluated set includes ambiguous currency symbols, ranges, conflicts, opt-outs, quotes with dates, and injected text. The mocked-provider run passed three checks for grounded quotes, unsupported quotes, and an invalid response shape. See [Live Gemini verification](#live-gemini-verification) for the separate provider run.

### Stability gate

The final soak uses a fresh backend source snapshot with the patched dependency lockfile, project `leadforge-soak-9bdc1b11`. It began December 9 at 15:38:45 PKT and is scheduled to reach 48 hours December 11 at 15:38:45 PKT if the host and Docker remain active. The earlier soak was stopped after 11 minutes and 32 seconds to move to the patched snapshot. Its samples recorded no request errors or duplicate effects and one restart. Only the final run counts toward the 48-hour gate. Inspect the current JSON Lines samples and the final drain via the documented commands. [Soak monitoring](runbook.md#monitor-the-local-soak)

At the 181-second sample, 30 jobs had been admitted and 20 had completed, with ten still pending. There was one worker restart, four injected attempt failures, zero terminal job failures, zero request errors, and zero duplicate effects. API and worker RSS were 118 and 108 MiB respectively with 19 PostgreSQL connections. Recent job completion p95 reached 32.0 seconds after the restart. These early observations leave the stability gate pending.

## Public portfolio rehearsal

December 9, 2026. Used an isolated source copy and disposable local PostgreSQL, Supabase Auth and Storage, and Redis. The original local workspace, user records, and frozen 48-hour soak were preserved. The local hosted rehearsal used two origins to model the Vercel frontend and Render API. It ran against a local Supabase gateway with sample AI and embeddings and simulated email.

| Check | Evidence |
| --- | --- |
| Branding and fixtures | The UI and page metadata credit Umar Abdullah. The primary entry is **Explore interactive demo**. Each session starts with the same fictional Demo Agency leads, deals, tasks, and service guide. A source scan of public UI, synthetic accounts, tests, metadata and sample documentation found no legacy branding. |
| Browser entry and Auth | Separate Chrome contexts at desktop and phone widths entered through a deep link and retained their sessions after refresh. The desktop entry also worked from the keyboard. Signing up directly through Supabase was denied in the hosted-mode test. |
| Workspace isolation | Each session could see just its own workspace. Cross-workspace CRM reads, writes, and document reads were denied. A task change only affected its own workspace. Direct PostgreSQL RLS and tenant-specific pricing retrieval were checked separately. |
| Rate and external safeguards | Concurrent visitor starts created independent workspaces. A further start hit the configured per-network limit with HTTP 429. A foreign origin was denied. The API denied changes to the demo AI allowance, live Gmail delivery, and Google account connection, even with OAuth settings present in the test environment. |
| CRM and AI workflows | Rehearsed import, sample qualification, review, approval, and simulated delivery. A confirmed opt-out blocked another delivery attempt and its workflow completed. The restricted hosted rehearsal also checked deal conversion, stage changes, follow-up completion, report totals, assistant history, knowledge citations, and versioned workflow execution. |
| Expiry and cleanup | The expired workspace was denied before cleanup. A subsequent worker tick removed its Auth account, profile, CRM data, completed and pending jobs, outbox rows, usage and workflow history, private Storage files, and embeddings. The other visitor and the invite-only reviewer retained access. |
| Regression and build | Lint, type checking, the production build, 18 unit tests, 42 API integration tests, and 16 desktop and phone Playwright tests passed. The build still reports the two Zod optimization-comment warnings from Week 12. The hosted-demo rehearsal was added to the GitHub Actions workflow and ran locally. |
| Hosting specification | Both configuration files passed instance validation against the providers' published schemas. A production build with a test `VITE_API_ORIGIN` included the configured origin. [Vercel Vite documentation](https://vercel.com/docs/frameworks/frontend/vite) · [Render Blueprint documentation](https://render.com/docs/blueprint-spec) |

The initial rehearsal exposed a foreign-key failure when an expired workspace already had job and outbox records. Migration 014 follows the child records' ownership links during erasure. The rerun exercised completed and pending jobs plus a completed opt-out automation before checking cleanup.

The real Vercel, Render, and Supabase endpoints still require an authorized hosted smoke test. Check TLS, browser CORS, the forwarded client IP used for rate limiting, Auth and Storage key handling, and worker connectivity to the private Redis instance. The proposed Render worker and persistent Key Value plans require approval for billable resources. The original 48-hour soak is a separate release gate. [Hosting configuration and rollout checks](public-portfolio.md) · [Render free-tier limits](https://render.com/docs/free)

## Live Gemini verification

December 9, 2026. The active local API and worker previously used `sample:hashed-terms:1` for embeddings. They now use the Gemini OpenAI-compatible embedding endpoint with `gemini-embedding-001`, 384 dimensions, and version `live:gemini-embedding-001:1`. No pgvector schema change was required. The adapter accepts Google's omitted first index while still checking array cardinality, explicit indices, and vector dimensions. The shared key is read on the server.

| Retrieval and isolation check | Result |
| --- | --- |
| Synthetic PDF reindex | Two PDFs had four 384-dimensional live chunks after reindexing. A separate control document retained its 384-dimensional sample chunk. Using that exact control vector with the live model version excluded the control from semantic matching. |
| Semantic search | The query “What does an arborist charge to prune branches?” had zero full-text matches against the target page. The live pgvector cosine similarity was 0.737 and both workspaces retrieved their own PDF on page 2. The two concurrent searches completed in 680 ms locally. |
| Price and citation isolation | The two workspaces returned their own USD 840 and USD 1490 details. A request for the other workspace's source returned HTTP 404. Gemini Flash-Lite cited the USD 840 PDF on page 2 in a 16.95-second assistant turn. Chrome opened the citation and displayed the source passage. |
| Usage measurement | Gemini's embedding response had no token usage object. LeadForge labels that metering as estimated. The active embedding configuration leaves other existing documents as they were. |
| Rate-limit behavior | Injected HTTP 429 responses were tested through the embedding indexer, search API and assistant. Indexing preserved the source and exposed a retry. Search returned keyword results with a warning, and the assistant labeled its fallback. Chrome also displayed the simulated keyword fallback warning. |
| Credential storage | Local Git ignored the active `.env` and environment-specific variants in a disposable repository. The exact key was absent from all 83 compiled browser files. The active checkout has no Git history. |

The two disposable retrieval workspaces and their files were removed. They recorded zero deliveries. Simulated mail and the separate sample-mode soak stayed active. Lint, type checking, the production build, 20 unit tests and the three focused provider integration tests passed.

### Live evaluation on the Week 12 holdout

`npm run eval:ai -- --live --holdout` attempted both reply extraction and lead qualification for all 36 labeled synthetic examples using `gemini-3.5-flash-lite`. The runner used batches of four standard requests, with at least 6.5 seconds between starts and a pause at each batch boundary. It observed no live HTTP 429. A separate injected 429 test stopped the runner after one request and preserved the provider's retry interval. No billing changes were made. Google exposes project-specific ceilings in AI Studio. [Gemini rate limits](https://aistudio.google.com/docs/rate-limits)

| First-pass metric | Reply extraction | Lead qualification |
| --- | ---: | ---: |
| Valid results per attempt | 20/36 (55.6%) | 16/36 (44.4%) |
| Schema validity of returned model results | 20/20 | 16/16 |
| Exact labeled reply fields among scored results | 77/80 (96.3%) | — |
| Exact explicit budgets among scored cases | 6/6 | — |
| Literal grounding of retained quotes | 14/14 | 33/33 |
| Successful response p50 / p95 | 1.70 s / 8.84 s | 5.35 s / 12.80 s |
| All attempts p50 / p95 | 3.25 s / 15.01 s | 5.35 s / 15.01 s |

The 36 unresolved calls comprised 24 HTTP 503s, 11 timeouts, and one request type error. Reply extraction had nine 503s and seven timeouts. Qualification had 15 HTTP 503s, four timeouts and one request type error. These failures produced no model output that could be scored. Of the completed reply fields, exact non-null precision was 11/14 and recall was 11/12. H08 lost a deadline qualifier, H34 interpreted a vague preference as a requirement, and H36 treated historical spending on a different project as the current budget. Every retained quote was present verbatim in the synthetic reply. Literal grounding measures source overlap and does not establish that the selected statement represents the intended field.

The deterministic opt-out check matched all 36 labels. It runs locally, independent of Gemini. The separate sample run scored 36/36 reply and 36/36 qualification schemas, 144/144 reply fields, 12/12 explicit budgets, and 24/24 grounded retained reply quotes. The mocked-provider run passed its three evidence and schema checks.

One bounded follow-up batch per operation retried eight transient failures with IPv4 preferred in the evaluation process. Two reply extractions and one qualification recovered. The remaining five attempts had two timeouts, two HTTP 503s, and one invalid qualification schema. Recovery brought the number of uniquely scored cases to **22/36 replies** and **17/36 qualifications**, with **85/88 exact reply fields**, **8/8 exact explicit budgets among the eight available of 12 labeled cases**, and **16/16 reply quotes plus 38/38 qualification quotes grounded**. The retry batch is too small to establish a network improvement. No live 429 occurred across the 80 evaluation requests. An injected 429 exercised the stop and retry guidance without consuming the project's quota.

## Gemini reliability follow-up

December 9, 2026. The earlier holdout used sequential operations with starts at least 6.5 seconds apart. Of 72 operations, 36 returned valid results. Failures included 24 HTTP 503s, 11 timeouts clustered near the old 15-second generation deadline, and one request error that lacked transport diagnostics. No HTTP 429 was observed. The API, AI worker, and document indexer could previously call Gemini independently. The sequential baseline shows that concurrency alone cannot explain the failures. An earlier IPv4-preferred retry recovered three of eight operations and did not establish a transport cause.

- Redis now shares two request slots per Gemini credential across chat and embeddings. The circuit opens after three transient failures within a minute, pauses for 30 seconds, and allows one recovery probe per endpoint and model. Retry delays use exponential backoff and jitter, with valid Retry-After hints as a minimum. Logs record upstream status, queue time, attempt latency, and safe transport error codes. [Gemini retry guidance](https://aistudio.google.com/docs/troubleshooting#retry-strategy)
- Interactive requests and embedding batches allow up to two attempts within a 26-second provider budget. The assistant has a 28-second turn budget across tool calls. Background generation jobs allow up to three durable attempts. BullMQ schedules retries and PostgreSQL persists the retry time. Delays above five minutes surface as a failed job with the provider retry window retained.
- A failed live assistant request returns an error and creates no conversation turn or suggestion. Retrying the question reuses its idempotency key. The job UI shows queued, running, scheduled retry, and failure states. Job retry checks the saved retry window and reuses one retry job per user and failed job. Qualification, drafting, and extraction still require the existing human review to apply changes.
- Embedding failures leave keyword search available with an on-screen notice. Query and indexed vectors are matched by version. Sample generation and sample embeddings still require explicit sample mode.

### Representative live run

The run selected H01, H08, H13, H20, H22, H26, H29, and H31 from the existing holdout. It used Gemini 3.5 Flash-Lite, sequential operation starts at least 10 seconds apart, and groups of four. It recorded 18 upstream calls for 16 operations. The corresponding 16 operations in the earlier full run returned nine valid results. Provider conditions and pacing differed between runs, so the comparison does not isolate the effect of the code changes.

| Operation | End-to-end valid output | p50 / p95 for all operations | p50 / p95 for successful operations |
| --- | ---: | ---: | ---: |
| Reply extraction | 8/8 (100%) | 7.47 s / 8.87 s | 7.47 s / 8.87 s |
| Lead qualification | 7/8 (87.5%) | 3.33 s / 15.19 s | 6.70 s / 15.19 s |
| Total | 15/16 (93.75%) | 6.70 s / 15.19 s | 7.47 s / 15.19 s |

All 15 returned results passed schema validation. Upstream outcomes were 15 HTTP 200 and three HTTP 503, with no live timeouts, connection errors, or HTTP 429. Qualification H01 recovered on retry. H26 received two 503s and remained the only failed operation.

Reply extraction matched 30/32 labeled fields (93.75%) and 2/2 explicit budgets. All seven returned reply quotes and all 19 returned qualification excerpts matched their sources verbatim. Both reply mismatches were missing the word “before” from a timeline. The qualification evaluator scores schema validity and grounding, and the reply labels provide the field-level accuracy figures. The deterministic opt-out detector matched 8/8 labels on these cases.

The live embedding smoke test indexed a synthetic two-page PDF in 2.25 seconds and returned a page-two passage in 0.71 seconds for a query with zero lexical matches. The stored vectors had 384 dimensions with version `live:gemini-embedding-001:1`. The passage link resolved, and the disposable workspace and PDF were then removed. Embedding retries and intermittent failures were injected in local tests. The real embedding smoke test did not encounter a provider error.

Lint, type checking, and the production build passed. Rollup still reports the two existing Zod annotation warnings. The local test suites passed 26 unit tests, 49 API integration tests, and 16 desktop and phone Chromium tests. Sample and mocked checks covered rate limiting, the shared Redis breaker, embedding version separation, keyword fallback, and the assistant's browser retry controls.

A separate simulated 503 reached the real local worker. PostgreSQL and BullMQ preserved its retry across worker interruption, and the second attempt produced exactly one qualification for review. A second job exhausted three attempts and produced no qualification. Both cases preserved the lead's confirmed fields. The live run did not exercise throttling or simultaneous free-tier traffic.

The local secret file is ignored, and the configured Gemini keys were absent from all 14 built JavaScript assets. Simulated email and the independent sample-mode soak continued separately. No billing changes were made.

## Portfolio release candidate

The December 9–10 local rehearsal used the production Vite build on a separate origin from the Express API. Independent desktop and phone browser sessions each created a private Demo Agency workspace through the one public entry button. The release seed uses fictional records and reserved example addresses. The old studio name is confined to the local seed upgrade utility.

The public visitor completed CSV import, sample qualification and human review, draft approval, simulated delivery, deal conversion through Won, and follow-up completion. Its won total changed from USD 36,500 to USD 42,500 while the second workspace kept the original totals. The rehearsal also verified private knowledge uploads and citations, cross-workspace denials, opt-out suppression, automation editing over browser CORS, the per-network admission limit, and the active-workspace cap. Expiry removed access, jobs, chunks, private files, and the synthetic Auth identity. The expired browser returned to the demo entry, and the independent second session remained active. Google connection and real delivery were blocked even with dummy OAuth configuration present.

### Deadline extraction

The extractor now expands short, literal evidence to its full temporal expression in the source, preserving qualifiers and both ends of ranges. Ambiguous or unsupported matches stay unknown. Twelve focused mocked Gemini cases passed, including missing qualifiers, range bounds, and quoted or conflicting text. The sample holdout still matched 144/144 labeled fields and 12/12 explicit budgets.

The two original live failures were retested separately on Gemini 3.5 Flash-Lite. H01 returned “before May 8” in 9.04 seconds after an upstream 503 and a successful retry. H08 returned “before 2027-02-10” in 0.86 seconds. Both kept their exact budget. The targeted rerun used three upstream requests. The public rehearsal used sample AI and simulated delivery throughout.

Lint, type checking, and the production build passed. The suites passed 38 unit tests, 49 API integration tests, and 16 desktop and phone browser tests. The two existing Zod annotation warnings still appear in the build.

The Vercel and Render files passed the platforms' published schema checks. Actual Vercel deep links, Render client IP forwarding, Supabase TLS and bucket access, private Redis connectivity, and hosted operations remain release gates after provisioning approval. The independent 48-hour soak is still running. [Public release setup](public-portfolio.md)
