# Invite-only hosted demo

## Plan for approval

Use one 512 MB Render web service for the React build and Express API, one 512 MB Render background worker, and a private 256 MB Render Key Value instance for BullMQ. Place all three in Singapore. Use a **new Supabase project** in Singapore for Auth and PostgreSQL. Start with Supabase Free if an active project slot is available. The project can pause after inactivity. The Render plan is about **US$24/month** at listed base rates, before any usage, taxes, or workspace subscription fees. Review the final billing estimate in the dashboards before applying the Blueprint. [Render pricing](https://render.com/pricing) · [Render Key Value persistence](https://render.com/docs/key-value#data-persistence) · [Supabase pricing](https://supabase.com/pricing)

The web service serves the sign-in screen over HTTPS. Every reviewer has separate credentials and a separate Demo Agency workspace. The demo operator provisions those accounts and distributes each credential privately. LeadForge keeps sample AI and simulated outreach enabled. This demo does not need custom SMTP, AI keys, Google OAuth, or a mail provider.

All steps that create external resources, push a private source repository, or enable a hosted URL are for after approval. The local Docker demo uses the existing `.env` and `compose.yaml` throughout.

## 1. Prepare the dedicated Supabase project

1. In the [Supabase dashboard](https://supabase.com/dashboard/projects), choose **New project**. Select the intended organization, a Free project slot, and the Singapore region. Give the project a name such as **LeadForge Reviewer Demo**, generate a unique database password, and save it privately. Record the project reference from the project dashboard URL.
2. In **Authentication → Settings**, disable **Allow new users to sign up** and **Allow anonymous sign-ins**. In **Authentication → Providers → Email**, keep email/password sign-in and **Confirm email** enabled. Reviewers will be created by an operator with their email confirmed. [Supabase Auth settings](https://supabase.com/docs/guides/auth/general-configuration)
3. In **Integrations → Data API**, turn off the Data API if enabled. The demo uses Supabase Auth and direct PostgreSQL connections. At minimum keep the `leadforge` schema out of **Exposed schemas**. [Supabase Data API controls](https://supabase.com/docs/guides/api/securing-your-api)
4. Click **Connect** and select **Session pooler**. Copy the exact IPv4 host and port 5432. Keep `postgres.PROJECT_REF` as the username for the operator connection. Use the URL-encoded database password. [Supabase connection modes](https://supabase.com/docs/guides/database/connecting-to-postgres)
5. In **Database → Settings → SSL Configuration**, enable SSL enforcement and download the project CA certificate. Wait for the database to finish restarting before running the setup. In **Settings → API Keys**, copy the **Publishable key** starting with `sb_publishable_`. The API origin is the project URL shown in **Connect**. [Supabase SSL configuration](https://supabase.com/docs/guides/platform/ssl-enforcement) · [Supabase API keys](https://supabase.com/docs/guides/api/api-keys)

## 2. Apply migrations and create the service logins

From `D:\LeadFlow`, copy the operator template and fill in the demo project reference and session-pooler admin URL:

```powershell
npm.cmd ci
if (!(Test-Path .env.hosted-demo)) {
  Copy-Item deploy/render/operator.env.example .env.hosted-demo
}
```

Use the CA file you downloaded. Set these variables in the same PowerShell terminal. Keep the two generated values for the Render database URLs in step 4, or supply their values in the ignored operator file from your password manager.

```powershell
$env:DEMO_DB_CA_BASE64 = [Convert]::ToBase64String([IO.File]::ReadAllBytes((Resolve-Path 'C:\path\to\prod-ca-2021.crt').Path))
$env:DEMO_API_DB_PASSWORD = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
$env:DEMO_WORKER_DB_PASSWORD = node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('hex'))"
npm.cmd run demo:setup
```

The operator command checks the project reference against the Session pooler login before connecting. It applies the LeadForge migrations, creates separate API and worker database roles, and assigns the passwords supplied above. The API switches to PostgreSQL's authenticated role with the verified user ID for each ordinary workspace operation. The worker has explicit grants for job and automation tables and rechecks the initiating user's workspace access. The admin database password stays with the operator. Re-running `demo:setup` reapplies grants and sets the role passwords to the supplied values. If you rotate a password, update the corresponding Render service before redeploying it.

## 3. Provision one account and workspace per reviewer

1. In the dedicated Supabase project, go to **Authentication → Users → Add user → Create new user**. Enter the reviewer's email and a fresh random password. Enable **Auto Confirm User** and create the account. Use separate passwords and avoid the local demo password. This operator-managed signup uses password sign-in and requires no mail delivery. [Supabase Admin user creation](https://supabase.com/docs/reference/javascript/auth-admin-createuser)
2. Supply the reviewer details in the operator terminal, then run the provisioning command. The script requires a confirmed account in that project.

```powershell
$env:DEMO_REVIEWER_EMAIL = 'reviewer@example.com'
$env:DEMO_REVIEWER_NAME = 'Reviewer Name'
npm.cmd run demo:reviewer
```

Repeat for each reviewer. The script assigns all fixture records for that workspace to the invited reviewer. Running it again for the same account preserves that reviewer's changes. The operator provisions membership. The hosted UI and API disable workspace creation, invites, membership edits, and settings changes. Synthetic CRM records and the sample CSV are appropriate for the demo.

For immediate workspace revocation, remove that reviewer's membership for their specific workspace in Supabase **SQL Editor**, using the user's UUID from **Authentication → Users** and the workspace UUID printed by `demo:reviewer`. Confirm the pair first. Then ban the reviewer account in **Authentication → Users** to stop future sign-ins. These actions preserve the CRM records for the operator.

## 4. Apply the Render Blueprint

1. Place the source tree in a private Git repository you control. This checkout currently has no Git metadata or remote. Review the files before pushing. Keep `.env`, `.env.hosted-demo`, CA downloads, and all passwords out of Git. [Render private Git repository access](https://render.com/docs/github)
2. In [Render](https://dashboard.render.com/), open **New → Blueprint**, connect the private repository, and select its deployment branch. Set the Blueprint path to `deploy/render/reviewer.yaml` for this optional paid, invite-only setup. The root `render.yaml` is for the free public portfolio. Review the web, worker, and queue plans and the pricing before choosing **Deploy Blueprint**. The Blueprint disables automatic app deployments. [Render Blueprints](https://render.com/docs/infrastructure-as-code)
3. Supply the prompted values for each named service. Use the same Supabase CA for both services. Copy the Supabase database host exactly as shown in the **Session pooler** connection string.

| Service or machine | Variable | Value |
| --- | --- | --- |
| Operator only | `DEMO_PROJECT_REF` | Reference for the dedicated Supabase demo project |
| Operator only | `DEMO_ADMIN_DATABASE_URL` | Session pooler URL using `postgres.PROJECT_REF` and the admin database password |
| Operator only | `DEMO_DB_CA_BASE64` | Base64 of the Supabase project CA certificate |
| Operator only | `DEMO_API_DB_PASSWORD`, `DEMO_WORKER_DB_PASSWORD` | Two distinct 64-character hex passwords for `demo:setup` |
| Operator only | `DEMO_REVIEWER_EMAIL`, `DEMO_REVIEWER_NAME` | One confirmed account and display name for each `demo:reviewer` run |
| Render web | `SUPABASE_URL` | Supabase project origin, such as `https://PROJECT_REF.supabase.co` |
| Render web | `SUPABASE_PUBLISHABLE_KEY` | The `sb_publishable_` key from that project |
| Render web | `DATABASE_URL` | `postgresql://lf_demo_api.PROJECT_REF:API_DB_PASSWORD@POOLER_HOST:5432/postgres` |
| Render worker | `DATABASE_URL` | `postgresql://lf_demo_worker.PROJECT_REF:WORKER_DB_PASSWORD@POOLER_HOST:5432/postgres` |
| Render web and worker | `DATABASE_CA_BASE64` | The same base64 CA text as `DEMO_DB_CA_BASE64` |
| Render worker | `REDIS_URL` | Injected from private `leadforge-demo-queue` by the Blueprint |
| Render web and worker | `NODE_VERSION`, `NODE_ENV`, `HOSTED_DEMO`, `LOCAL_DEMO`, `AI_PROVIDER` | Set by the Blueprint to `24.22.1`, `production`, `true`, `false`, and `sample` |
| Render web | `SERVE_WEB`, `PORT` | Blueprint sets `SERVE_WEB=true`. Render provides the port. |

The PostgreSQL driver uses the CA to verify the hostname and certificate. Leave SSL query parameters off both runtime database URLs and the operator URL. Express serves the built frontend at the same origin as the API. It sends only the public Auth origin and publishable key to the browser. Vite build-time Auth variables, the admin database URL, and Supabase secret or service-role keys belong outside both runtime services.

4. When Render has assigned the final HTTPS web origin, set it under **Supabase → Authentication → URL Configuration → Site URL**. Password sign-in needs no additional redirects. Add only exact approved addresses to **Redirect URLs** if an Auth link flow is introduced later. Verify the Render web health check and worker logs before sharing. [Supabase Auth URL configuration](https://supabase.com/docs/guides/auth/redirect-urls)
5. Share the web URL and sign-in email privately. Transmit each password through your approved password-sharing channel. Ask reviewers to use **Try the demo workflow** on the overview. Keep passwords out of URLs and ordinary messages.

## 5. Validate the hosted environment before sharing

- Confirm the real Render web health check is green, the worker stays running, and Redis uses private access, no eviction, and journal plus snapshot persistence.
- Use an unauthenticated browser to confirm that the sign-in screen offers neither signup nor local demo credentials. Check the Supabase project has signup and anonymous authentication disabled.
- Sign in as two distinct test reviewers in separate browser profiles. Both should start at $114,500 open, $36,500 won, 42% conversion and 3 overdue tasks. Each account should list just its own workspace.
- As the first test reviewer, import Meridian, qualify it, approve an **AI sample output** draft, simulate delivery, convert it for $6,000, move it to Won, and complete an overdue follow-up. Refresh and confirm the first workspace has $42,500 won while the second still shows $36,500 won. The second reviewer's CSV preview should still show Meridian ready. Verify a second reviewer cannot load the first reviewer's workspace even when given its ID.
- Verify worker processing and persisted rows after a Render manual redeploy. Create fresh reviewer accounts for the actual review if untouched totals are needed.

Use `npm.cmd run test:hosted-demo` after a production build to run the isolated local rehearsal. It creates a disposable Docker project and uses ports 5080, 56431, 56432, 56380, and 58026. It uses the same migrations, provisioning code, and runtime roles against local GoTrue, PostgreSQL, and Redis. Install Chromium with `npx.cmd playwright install chromium` or set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to an installed Chromium browser. Render connectivity, Supabase pooler TLS and role grants, the final hosted hostname, and real browser isolation on the hosted URL require hosted verification.
