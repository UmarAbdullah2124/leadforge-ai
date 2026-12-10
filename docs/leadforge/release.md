# Week 12 release checklist

## Scope and audit

The release candidate runs locally with synthetic data, sample AI, and simulated email. The public portfolio uses Vercel Hobby and the separate Supabase Free project. Vercel hosts the frontend, API, and queue consumer. PostgreSQL retains durable job state and Supabase Cron checks for pending work. [Portfolio setup](vercel-portfolio.md)

| Week | Local evidence | Remaining verification |
| --- | --- | --- |
| 1 | Supabase sign-in, seed, workspace roles, and two-tenant SQL and API checks | Remote staging authentication and origin configuration |
| 2 | Lead search, pagination, directory, and idempotent CSV imports with invalid-row feedback | Larger operational imports |
| 3 | Qualified lead conversion, stage history, follow-ups, and simulated sales journey | Real customer workflow feedback |
| 4 | AI worker and outbox, missing Redis jobs and killed-worker recovery | Complete stability gate |
| 5 | Typed qualification, reproducible scores, evidence review, and synthetic evaluation | Real-world subject-matter accuracy and calibrated scoring |
| 6 | Inbox reply analysis, reviewable opt-out, version-bound approval and delivery checks | Controlled external delivery, if authorized |
| 7 | PDF and text ingestion, private Storage, vectors, citations, two-tenant retrieval, deletion and restore | Live embedding compatibility |
| 8 | Typed CRM tools, server totals, citations, confirmations, rejected writes and mocked injection tests | Live model tool selection |
| 9 | Versioned triggers and actions, reminders, replay and partial failure tests | Long-running load and operational thresholds |
| 10 | Mocked OAuth and revocation, Gmail sync and exact-once guard, Calendar idempotency and invite gates | Controlled live OAuth, Gmail and Calendar smoke tests |
| 11 | RLS reporting, fixed cohorts, forecast override history, usage quotas, redacted logs and health | Staging tail latency, monitoring ownership and production retention policy |

## Page 37 self-evaluation

| Category | Points | Evidence and deductions |
| --- | ---: | --- |
| Core CRM workflow | 20/20 | Lead-to-customer browser flows and deterministic PostgreSQL totals |
| Data model and tenant security | 19/20 | Composite constraints, two-workspace API and RLS tests, privacy cleanup and restore. Hosted privacy and recent-login policy need release validation |
| AI engineering | 18/20 | Typed tools, evidence checks, fixture extraction and controlled failures. Live model accuracy and quality remain unverified |
| Automation reliability | 14/15 | Durable retries, partial failures, real worker restart and restored pending work. Full soak still pending |
| Frontend and accessibility | 9/10 | Desktop and phone routes, keyboard navigation, dialogs, stage controls and empty states. Broader assistive-technology testing pending |
| Testing and operations | 7/10 | Local CI-equivalent checks and recovery rehearsal. GitHub execution, full soak, and staged recovery pending |
| Documentation and demo | 5/5 | Setup, API, role matrix, ERD, runbooks, and timed demonstration |
| **Local self-assessment** | **92/100** | Production release still depends on the gates below |

## Gate checklist

- [x] Local sample-mode CRM, RAG, assistant, workflow and report regression suite.
- [x] Exercised cross-tenant reads and writes, opt-out and approval checks, and private archive access.
- [x] Local database and private Storage restore, including vectors, permissions, and resumed work.
- [x] Accessibility smoke on desktop and phone with the keyboard paths documented.
- [x] CI workflow and hosting configuration prepared locally.
- [ ] 48-hour soak and final drain with stable resource trends.
- [x] Run GitHub Actions on the portfolio source release. [Passing run](https://github.com/UmarAbdullah2124/leadforge-ai/actions/runs/48390573693)
- [x] Rehearse isolated portfolio sessions, private uploads, and worker recovery from a local Vercel-style runtime against the hosted Supabase Free project.
- [x] Deploy the frontend, API, and queue consumer on Vercel Hobby. [Public portfolio demo](https://leadforge-ai-coral.vercel.app)
- [x] Enable Supabase Cron and verify real queue delivery, interrupted-job recovery, private uploads and deletion, and the complete demo workflow with two independent browser sessions. [Production verification](verification.md#public-vercel-hobby-release)
- [ ] Approved live-provider and OAuth smoke tests for any capability considered for external use.
- [ ] Launch decisions for data handling, consent, recent-login policy, support, retention, and private beta.

The local verification passed rule, role, and delivery guard tests using sample or mocked providers. Actual external sends, invitations and staged authorization remain separate release gates. Simulated messages and forecasts are labeled in the UI. [Verification results](verification.md)

## Prioritized remaining work

1. Finish the soak, archive its result, and investigate any loss, duplicate, resource growth, or SLO breach before promotion.
2. Run the repository checks in GitHub and rehearse staging with approved infrastructure, scoped credentials, alert routing, and database plus object recovery.
3. Complete privacy and support procedures for the actual deployment. Add recent-login protection for irreversible account changes and check hosted Auth and Storage erasure behavior.
4. Enable integrations only after dedicated smoke tests and consent review. Keep manual CRM and sample mode available for capabilities awaiting approval.
5. Run assistive-technology checks and a private beta with consenting users. Track task completion, draft usefulness, and time saved before considering pricing.

## Ten-minute demonstration

| Time | Walkthrough |
| --- | --- |
| 0:00–1:00 | Describe the freelance or agency lead-handling problem. Open the synthetic Demo Agency workspace and identify sample AI and simulated mail. |
| 1:00–2:15 | Open Leads, preview the sample CSV, review duplicate and invalid rows, and commit the ready row. |
| 2:15–3:45 | Open the imported lead, qualify it, inspect a quoted evidence item and score, and review missing facts. |
| 3:45–5:00 | Generate a draft, edit it, approve the exact new version, and demonstrate simulated delivery. |
| 5:00–6:30 | Record a synthetic incoming reply, review extracted details, convert the qualified lead, move its deal, and complete a follow-up. |
| 6:30–7:45 | Record an opt-out reply, confirm it, and show blocked outreach. Show the audit timeline and the triggering automation result. |
| 7:45–9:00 | Open a knowledge citation in an assistant answer, review an assistant task proposal, then show the report and monthly estimates. |
| 9:00–10:30 | Walk through the ERD, the two-workspace test, restore evidence, evaluation outcomes, local health checks and the pending soak. End with staged and live-provider gates. |

Use disposable workspaces for deletion demonstrations. Keep attendee invitations and live outreach disabled for the release walkthrough. [Architecture](architecture.md) · [Runbook](runbook.md)
