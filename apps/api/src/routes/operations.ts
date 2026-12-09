import type { Router } from 'express';
import { z } from 'zod';
import { first,rows } from '../db';
import { audit,required } from '../domain';
import { managedDemoAccess,owner,staff,type Scoped } from '../http';
import { publicDemo } from '../demo';

export function operationsRoutes(router:Router,scope:Scoped) {
  router.get('/usage',scope(async({db,w,role})=>{
    staff(role);
    const limit=required(await first<{ai_hourly_limit:number}>(db,'select ai_hourly_limit from workspaces where id=$1',[w]));
    const recent=await rows(db,`select kind,mode,model,status,usage_source,count(*)::int count,
      sum(input_tokens)::float8 input_tokens,sum(output_tokens)::float8 output_tokens,
      round(avg(latency_ms))::int latency_ms,sum(estimated_cost_usd)::float8 estimated_cost_usd
      from ai_requests where workspace_id=$1 and created_at>now()-interval '24 hours'
      group by kind,mode,model,status,usage_source order by kind,mode,model,status,usage_source`,[w]);
    const hour=await first<{count:number}>(db,"select count(*)::int count from ai_requests where workspace_id=$1 and created_at>now()-interval '1 hour'",[w]);
    return {limit:limit.ai_hourly_limit,used:hour?.count||0,recent};
  }));
  router.patch('/usage/limit',scope(async({db,w,role,actor,req})=>{
    if(publicDemo) managedDemoAccess();
    owner(role);
    const {limit}=z.strictObject({limit:z.number().int().min(1).max(10000)}).parse(req.body);
    await db.query('select pg_advisory_xact_lock(hashtextextended($1,71))',[w]);
    await db.query('update workspaces set ai_hourly_limit=$2 where id=$1',[w,limit]);
    await audit(db,w,actor,'Workspace AI limit updated',null,{limit});
    return {limit};
  }));
  router.get('/operations',scope(({db,w,role})=>{
    staff(role);
    return rows(db,`select 'AI jobs' queue,count(*) filter(where state in ('queued','running'))::int pending,
        count(*) filter(where state='failed')::int failed,coalesce(extract(epoch from now()-min(created_at) filter(where state in ('queued','running')))::int,0) "oldestSeconds"
      from jobs where workspace_id=$1
      union all select 'Documents',count(*) filter(where state in ('Queued','Processing','Deleting'))::int,
        count(*) filter(where state in ('Failed','Delete failed'))::int,
        coalesce(extract(epoch from now()-min(created_at) filter(where state in ('Queued','Processing','Deleting')))::int,0)
      from documents where workspace_id=$1
      union all select 'Workflow actions',count(*) filter(where a.state='Queued')::int,count(*) filter(where a.state='Failed')::int,
        coalesce(extract(epoch from now()-min(r.created_at) filter(where a.state='Queued'))::int,0)
      from rule_action_runs a join rule_runs r on (a.workspace_id,a.run_id)=(r.workspace_id,r.id) where a.workspace_id=$1
      union all select 'Google operations',count(*) filter(where state in ('Queued','Running'))::int,
        count(*) filter(where state in ('Failed','Unknown','Blocked'))::int,
        coalesce(extract(epoch from now()-min(created_at) filter(where state in ('Queued','Running')))::int,0)
      from google_jobs where workspace_id=$1`,[w]);
  }));
}
