import { randomUUID } from 'node:crypto';
import { first,transaction } from '../../api/src/db';
import { expirePublicDemo } from '../../api/src/services/public-demo';
import { logEvent } from '../../api/src/telemetry';
import { runAiJob,TerminalJobError } from './ai-job';
import { dispatchAutomationEvents,runNextAutomationAction } from './automation';
import { processDocuments } from './documents';

export async function drainPortfolioWork() {
  const token=randomUUID();
  const started=Date.now();
  const acquired=await transaction(db=>first(db,`insert into worker_leases(name,token,expires_at)
    values('portfolio',$1,clock_timestamp()+interval '90 seconds') on conflict(name) do update
    set token=excluded.token,expires_at=excluded.expires_at where worker_leases.expires_at<=clock_timestamp() returning token`,[token]));
  if(!acquired) return;
  try {
    await expirePublicDemo();
    for(let index=0;index<4&&Date.now()-started<22_000;index++) {
      if(!await processDocuments()) break;
    }
    await dispatchAutomationEvents();
    for(let index=0;index<8&&Date.now()-started<25_000;index++) {
      if(!await runNextAutomationAction()) break;
    }
    for(let index=0;index<8&&Date.now()-started<40_000;index++) {
      const next=await transaction(db=>first<{workspaceId:string;id:string;attempts:number}>(db,`select j.workspace_id "workspaceId",j.id,j.attempts
        from outbox o join jobs j on (j.workspace_id,j.id)=(o.workspace_id,o.job_id) join workspaces w on w.id=j.workspace_id
        where w.deleting_at is null and (w.public_demo_expires_at is null or w.public_demo_expires_at>now())
          and (j.state='queued' or (j.state='running' and j.updated_at<=now()-interval '90 seconds'))
          and (j.retry_at is null or j.retry_at<=now()) order by j.created_at,j.id limit 1`));
      if(!next) break;
      await transaction(db=>db.query('update outbox set dispatched_at=now() where workspace_id=$1 and job_id=$2',[next.workspaceId,next.id]));
      try { await runAiJob(next,next.attempts,true); }
      catch(error) { if(!(error instanceof TerminalJobError)) throw error; }
    }
  } finally {
    await transaction(db=>db.query("delete from worker_leases where name='portfolio' and token=$1",[token]));
    logEvent('serverless_worker_finished',{latency_ms:Date.now()-started});
  }
}
