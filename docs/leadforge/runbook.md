# Local operations and disaster recovery

Run commands from the repository root with Docker Desktop active. A fresh local setup uses the sample providers and simulated delivery in the environment template. Keep credentials in server-side environment variables and outside commits and artifacts. [Setup](../../README.md#windows-setup)

| Symptom | First checks and recovery |
| --- | --- |
| API returns 401 | Check session expiry, the Supabase Auth container, and the local proxy. Sign back in and verify workspace membership. |
| Queue age rises | Check readiness, Redis, the worker, quota, and the PostgreSQL outbox. Restart the worker after dependencies recover. PostgreSQL receipts can repopulate Redis. |
| A workflow appears duplicated | Compare the rule version, event key, run ID, and action receipt. Retry only failed actions after checking recorded effects. |
| Gmail reports uncertain delivery | Use the read-only Sent reconciliation on the draft. Keep the attempt and its stable message identifier. |
| Knowledge results are stale | Check indexing state, visibility, and embedding model and version. Reindex after a model change. |
| AI limits or cost rise | Lower the workspace limit and use manual editing or sample mode while reviewing requests and estimates. |
| Workspace deletion is pending | Keep the worker and private Storage available. Follow the deletion receipt in the workspace shell and retry a failed request with the original workspace name. |

## Retention and requests

An account export includes the profile, memberships, private assistant history, notifications, and attributed usage. Workspace owners can export workspace CRM data and originals. Other members export their own private assistant history separately. Exports contain sensitive data and exclude credentials, OAuth secrets, and derived vectors. The workspace export limit is 32 MiB and 25,000 rows. Larger exports require an operator-assisted snapshot.

Export any required records and disconnect Google before deleting a workspace. Confirm the exact workspace name. The worker removes private originals and derived chunks, then purges the tenant's records and pending jobs. The requester can see the receipt after workspace access closes. Transfer sole ownership or finish deleting that workspace before deleting an account. The local application removes the Auth identity and private account records. Shared CRM and audit rows keep a pseudonymous actor key, with assigned work handed to a current owner. Free text in shared CRM records follows the workspace owner's data policy.

The retention command defaults to a preview. An authorized operator can inspect counts before applying bounded batches.

```powershell
npm.cmd run retention
npm.cmd run retention -- --apply
```

| Data class | Runbook policy |
| --- | --- |
| Invitations | Purge 30 days after expiry, including used invitations. |
| OAuth states | Purge one day after expiry. Disconnection uses the existing token-revocation process. |
| AI usage | Purge settled receipts after 90 days and abandoned starts after seven days. |
| Erasure receipts | Keep completed receipts for 90 days. Keep pending and failed requests for recovery. |
| CRM, audit, idempotency | Retain while the workspace exists. Preserve delivery and workflow receipts to prevent duplicate effects. |
| Logs, backups | Set an operator-owned rotation policy before beta. An example policy is seven days for synthetic diagnostics and 30 days for encrypted recovery copies. |

## Combined backup and restore

Run `npm.cmd run test:operations` to rehearse in a disposable Docker project. It indexes two private originals, stops the worker, and stages an undispatched job. Keep Gmail sending and Calendar invitations off during recovery. Hold credentials separately from the archives.

The rehearsal runs these commands inside its Docker project. The override mounts the source Storage volume read-only and gives the restore an independent writable volume. GNU tar preserves the extended attributes used by the filesystem backend. The first restore with a plain tar reproduced a Storage read failure and led to the corrected archive command.

```text
pg_dump -U postgres -Fc -f /tmp/leadforge-operations.dump leadforge
tar --xattrs --xattrs-include='*' -cf /tmp/private-storage.tar -C /recovery/source .
createdb -U postgres -T template0 leadforge_restore
pg_restore -U postgres --exit-on-error -d leadforge_restore /tmp/leadforge-operations.dump
tar --xattrs --xattrs-include='*' -xf /tmp/private-storage.tar -C /recovery/restored
```

The verification starts a second Storage service on port 56435 and checks both originals through its object API. It verifies an ordinary member cannot read private objects directly, checks restored vector dimensions and RLS, and processes the pending job against the restored database. Restore through verified job completion took about 10 seconds on the synthetic data set. Hosted backups and separate object-storage backends require a separate rehearsal and recovery objective. [Supabase Storage schema](https://supabase.com/docs/guides/storage/schema/design)

During a release incident, pause writers and workers, take an incident copy, and restore to a fresh environment. Verify authentication, tenant access, record totals, files, vectors, and pending receipts before admitting writes. Reconcile uncertain external operations before enabling delivery workers. Roll back application code against a compatible schema. Review destructive database rollback as a separate recovery operation.

## Monitor the local soak

`npm.cmd run soak:start` runs a synthetic 48-hour workload in a separate Docker project on ports 55441, 55442, 55444, 55380, 58027, and 4083. Keep the machine awake and Docker active. The runner records API and worker memory, database connections, request latency, queue age, job latency, retries, restarts, and duplicate effects. It refreshes synthetic Auth sessions and injects transient failures into the sample worker. The gate remains pending through the full window and final queue drain.

```powershell
Get-Content .local/soak/run.json
Get-Content .local/soak/samples.jsonl -Tail 5
Get-Content .local/soak/samples.jsonl -Tail 1 -Wait
Get-Content .local/soak/stderr.log -Tail 30
```

To stop deliberately, run `New-Item -ItemType File .local/soak/stop`. The runner records the stopped result and tears down its own Docker project. A stopped or interrupted run requires a new full stability window.
