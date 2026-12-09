import type { Router } from 'express';
import { z } from 'zod';
import { automationRule,line,type AutomationRule } from '@leadforge/shared';
import { first,rows } from '../db';
import { audit,conflict,required } from '../domain';
import { owner,param,staff,type Scoped } from '../http';

const legacyRule=z.strictObject({name:line,trigger:z.enum(['Priority lead','Task due','Negotiation entered','Outreach opt-out']),
  threshold:z.number().int().min(75).max(100).default(75),action:z.enum(['Notify owner','Create follow-up']),enabled:z.boolean().default(true)});
function parseRule(input:unknown) {
  const legacy=legacyRule.safeParse(input);
  if(!legacy.success) {
    const {expectedVersion,...definition}=z.object({expectedVersion:z.number().int().positive().optional()}).passthrough().parse(input);
    return {definition:automationRule.parse(definition),expectedVersion};
  }
  const {name,trigger,threshold,action,enabled}=legacy.data;
  const definition:AutomationRule={name,
    trigger:trigger==='Priority lead'?'Lead qualification completed':trigger==='Negotiation entered'?'Deal stage changed':trigger,
    conditions:trigger==='Priority lead'?[{field:'score',op:'gte',value:threshold}]
      :trigger==='Negotiation entered'?[{field:'stage',op:'eq',value:'Negotiation'}]:[],
    actions:action==='Notify owner'?[{type:'notify',title:name}]:[{type:'create_follow_up',title:name,priority:'Medium',dueDays:1}],enabled};
  return {definition,expectedVersion:undefined};
}

export function automationRoutes(router:Router,scope:Scoped) {
  router.get('/notifications',scope(({db,w})=>rows(db,'select id,title,href,created_at from notifications where workspace_id=$1 order by created_at desc limit 8',[w])));
  router.get('/rules',scope(async({db,w,role})=>{
    staff(role);
    const items=await rows(db,`select r.id,r.enabled,v.version,v.name,v.trigger,v.conditions,v.actions,v.created_at "createdAt",
      coalesce((select (c->>'value')::int from jsonb_array_elements(v.conditions) c where c->>'field'='score' limit 1),v.threshold) threshold,
      coalesce(v.action,case v.actions->0->>'type' when 'notify' then 'Notify owner' when 'create_follow_up' then 'Create follow-up' end) action
      from rules r join rule_versions v on (v.workspace_id,v.rule_id,v.version)=(r.workspace_id,r.id,r.current_version)
      where r.workspace_id=$1 order by r.created_at desc,r.id`,[w]);
    const history=await rows(db,`select n.id,n.version,n.state,n.attempts,n.error,n.created_at,n.effect_id,v.name,v.trigger,v.action,e.created_at "eventAt",
      e.key "eventKey",e.payload source,coalesce(a.items,'[]'::jsonb) actions
      from rule_runs n join rule_versions v on (v.workspace_id,v.rule_id,v.version)=(n.workspace_id,n.rule_id,n.version)
      join rules r on (r.workspace_id,r.id)=(n.workspace_id,n.rule_id)
      join rule_events e on (e.workspace_id,e.key)=(n.workspace_id,n.event_key)
      left join lateral (
        select jsonb_agg(jsonb_build_object('id',a.id,'actionIndex',a.action_index,'type',a.type,'state',a.state,'attempts',a.attempts,
          'error',a.error,'result',case when j.id is null then a.result
            else a.result||jsonb_build_object('jobState',j.state,'jobError',j.error) end,
          'nextAttemptAt',a.next_attempt_at,'finishedAt',a.finished_at,
          'retryable',a.state='Failed' and r.enabled and r.enabled_since<=e.created_at and exists (
            select 1 from memberships m where m.workspace_id=n.workspace_id and m.user_id=v.actor_id and m.role='owner'
          )) order by a.action_index) items from rule_action_runs a
          left join jobs j on j.workspace_id=a.workspace_id and a.type='generate_draft' and j.id::text=a.result->>'id'
          where (a.workspace_id,a.run_id)=(n.workspace_id,n.id)
      ) a on true
      where n.workspace_id=$1 order by n.created_at desc,n.id limit 50`,[w]);
    const usage=await rows(db,'select provider,state,count(*)::int count from ai_usage where workspace_id=$1 group by provider,state order by provider,state',[w]);
    return {items,history,usage};
  }));
  router.get('/rules/:id/versions',scope(async({db,w,role,req})=>{
    staff(role);
    const id=param(req);
    required(await first(db,'select id from rules where workspace_id=$1 and id=$2',[w,id]));
    return rows(db,`select rule_id id,version,name,trigger,conditions,actions,enabled,created_at "createdAt"
      from rule_versions where workspace_id=$1 and rule_id=$2 order by version desc limit 50`,[w,id]);
  }));
  const save=scope(async({db,w,role,actor,req})=>{
    owner(role);
    const {definition,expectedVersion}=parseRule(req.body);
    const current=req.params.id?required(await first<{id:string;current_version:number}>(db,
      'select id,current_version from rules where workspace_id=$1 and id=$2 for update',[w,param(req)])):null;
    if(expectedVersion!==undefined&&expectedVersion!==current?.current_version) conflict('The rule changed. Reopen the editor to review the latest version.');
    const rule=current||required(await first<{id:string}>(db,`insert into rules(workspace_id,enabled,enabled_since)
      values($1,$2,case when $2 then clock_timestamp() end) returning id`,[w,definition.enabled]));
    const version=(current?.current_version||0)+1;
    if(current) await db.query(`update rules set current_version=$4, enabled_since=case
      when not $3 then null when not enabled then clock_timestamp() else enabled_since end, enabled=$3
      where workspace_id=$1 and id=$2`,[w,rule.id,definition.enabled,version]);
    await db.query(`insert into rule_versions(workspace_id,rule_id,version,name,trigger,actor_id,conditions,actions,enabled)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [w,rule.id,version,definition.name,definition.trigger,actor,JSON.stringify(definition.conditions),JSON.stringify(definition.actions),definition.enabled]);
    await audit(db,w,actor,current?'Automation revised':'Automation created',rule.id,{version,enabled:definition.enabled});
    return {id:rule.id,version};
  });
  router.post('/rules',save);
  router.put('/rules/:id',save);
  router.post('/runs/:id/retry',scope(async({db,w,role,actor,req})=>{
    owner(role);
    const run=required(await first<{id:string;state:string;active:boolean;owner_active:boolean}>(db,`select n.id,n.state,
      r.enabled and coalesce(r.enabled_since<=e.created_at,false) active,
      exists(select 1 from memberships m where m.workspace_id=v.workspace_id and m.user_id=v.actor_id and m.role='owner') owner_active
      from rule_runs n join rules r on (r.workspace_id,r.id)=(n.workspace_id,n.rule_id)
      join rule_versions v on (v.workspace_id,v.rule_id,v.version)=(n.workspace_id,n.rule_id,n.version)
      join rule_events e on (e.workspace_id,e.key)=(n.workspace_id,n.event_key)
      where n.workspace_id=$1 and n.id=$2 for update of n`,[w,param(req)]));
    if(run.state!=='Failed') conflict('Only failed runs can be retried.');
    if(!run.active||!run.owner_active) conflict('The rule was disabled for this event or its version author lost owner access.');
    const count=await db.query(`update rule_action_runs set state='Queued',cycle_attempts=0,next_attempt_at=now(),error=null,finished_at=null
      where workspace_id=$1 and run_id=$2 and state='Failed'`,[w,run.id]);
    if(!count.rowCount) conflict('This run has no failed actions to retry.');
    await db.query("update rule_runs set state='Queued',error=null where workspace_id=$1 and id=$2",[w,run.id]);
    await audit(db,w,actor,'Automation retried',run.id,{failedActions:count.rowCount});
    return {id:run.id};
  },202));
}
