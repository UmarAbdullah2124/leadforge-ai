# API and role permissions

Express exposes its route inventory, method, common error contracts and request fields in OpenAPI 3.1. The local API serves the same document. App requests use a Supabase access token in the Authorization header. Most routes also require the active workspace UUID in the path. Versioned writes use the value returned by the latest read. Replay-safe submissions use a stable Idempotency-Key for the same intent. [OpenAPI file](../../apps/api/src/openapi.json) · [Local API document](http://localhost:5173/api/v1/openapi.json)

In public portfolio mode, `POST /demo/sessions` accepts an empty JSON object from the configured frontend origin. It returns the visitor's Auth tokens and expiration. It enforces network and shared capacity limits with a `Retry-After` header. The visitor is an owner of its own synthetic workspace. Team administration, privacy administration, changes to AI usage limits and live integrations are disabled in this mode. [Portfolio hosting guide](public-portfolio.md)

| Operation | Owner | Manager | Representative |
| --- | --- | --- | --- |
| Workspace settings, invitations, membership changes | Manage | Read applicable settings | Read applicable settings |
| CRM leads, deals, and tasks | Workspace | Workspace | Assigned records |
| Directory and linked activities | Workspace | Workspace | Directory access and assigned lead activity |
| Qualification and reply review | Workspace | Workspace | Assigned lead |
| Draft preparation | Workspace | Workspace | Assigned lead |
| Draft approval and delivery | Allowed with current approval and permission | Same | Unavailable |
| Confirm supported opt-out | Workspace | Workspace | Assigned contact through lead |
| Knowledge read | Workspace and staff documents | Same | Workspace documents |
| Knowledge upload, reindex, ACL and delete | Allowed | Allowed | Unavailable |
| Assistant history and decisions | Own history and currently accessible records | Same | Own history and assigned records |
| Automation rules and retry | Manage | View | Own notifications and recommendations |
| Analytics | Workspace | Workspace | Assigned data |
| Team performance, CSV export, probability override | Allowed | Allowed | Unavailable |
| Stage defaults and AI allowance | Manage | Read | Read stage defaults |
| AI usage and queue metrics | View | View | Unavailable |
| Google connection, revocation and sync controls | Manage | View status | Unavailable |
| Imported Gmail threads and Calendar changes | Staff access and confirmation | Same | Unavailable |
| Export or delete local account | Own identity | Own identity | Own identity |
| Export or delete local workspace | Allowed, with typed confirmation for deletion | Unavailable | Unavailable |

Examples below use a token and workspace ID obtained from the local app. Output files may contain workspace data. Keep them outside version control.

```powershell
$api = 'http://localhost:5173/api/v1'
$headers = @{ Authorization = "Bearer $env:LEADFORGE_TEST_TOKEN" }
Invoke-RestMethod "$api/workspaces/$env:LEADFORGE_TEST_WORKSPACE/reports/analytics" -Headers $headers
Invoke-WebRequest "$api/privacy/account/export" -Headers $headers -OutFile account.json
Invoke-RestMethod "$api/health/ready"
```

Errors use an object with a code, message, and request ID. Workspace requests with an unavailable tenant return 404. Restricted operations return 403, validation returns 422, and conflicts in record state return 409. AI or request throttling returns 429. Readiness returns 503 when a required local dependency is unavailable.
