import {
  automationAction,automationPayload,automationRule,matchesAutomation,
  type AutomationAction,type AutomationPayload,type AutomationResult,type AutomationRule,type Role,
} from '@leadforge/shared';
import { first,rows,transaction } from '../../api/src/db';
import { ApiError,audit,required } from '../../api/src/domain';
import type { WorkspaceActor } from '../../api/src/http';
import { workflowSuggestion } from '../../api/src/assistant/turns';
import { createTask } from '../../api/src/services/crm-actions';
import { enqueueJob } from '../../api/src/services/jobs';
import { errorCode,logEvent } from '../../api/src/telemetry';
import { workingWorkspace } from '../../api/src/services/lifecycle';

interface Event {workspace_id:string;key:string;trigger:AutomationRule['trigger'];payload:unknown}
interface RuleVersion {id:string;version:number;name:string;conditions:unknown;actions:unknown}
interface Work {
  workspace_id:string;id:string;run_id:string;rule_id:string;action_index:number;cycle_attempts:number;
  name:string;actor_id:string;actions:unknown[];trigger:AutomationRule['trigger'];payload:unknown;
  depth:number;event_at:string;date:string;
}
interface Source {owner_id:string;lead_id:string|null;deal_id:string|null}
class Skip extends Error {}

export async function dispatchAutomationEvents() {
  await transaction(async db=>{
    await db.query("set local lock_timeout='2s'");
    await db.query(`insert into rule_events(workspace_id,key,trigger,payload,depth)
      select t.workspace_id,'reminder:'||t.id||':'||t.due,'Task due',
        jsonb_build_object('taskId',t.id,'due',t.due,'taskPriority',t.priority),t.automation_depth
      from tasks t join workspaces w on w.id=t.workspace_id
      where w.deleting_at is null and (w.public_demo_expires_at is null or w.public_demo_expires_at>now())
        and t.completed_on is null and t.due<=coalesce(w.demo_date,(now() at time zone w.timezone)::date)
        and exists (select 1 from rules r join rule_versions v on (v.workspace_id,v.rule_id,v.version)=(r.workspace_id,r.id,r.current_version)
          where r.workspace_id=t.workspace_id and r.enabled and v.trigger='Task due')
        and not exists (select 1 from rule_events e where e.workspace_id=t.workspace_id and e.key='reminder:'||t.id||':'||t.due)
      order by t.due,t.id limit 50 on conflict do nothing`);
    const events=await rows<Event>(db,`select workspace_id,key,trigger,payload from rule_events
      where processed_at is null and exists(select 1 from workspaces w where w.id=rule_events.workspace_id
        and w.deleting_at is null and (w.public_demo_expires_at is null or w.public_demo_expires_at>now()))
      order by created_at,key limit 25 for update skip locked`);
    for(const event of events) {
      if(!await workingWorkspace(db,event.workspace_id,true)) continue;
      const payload=automationPayload.safeParse(event.payload);
      if(payload.success) {
        const versions=await rows<RuleVersion>(db,`
          select r.id,v.version,v.name,v.conditions,v.actions from rule_events e
          join rules r on r.workspace_id=e.workspace_id and r.enabled and r.enabled_since<=e.created_at
          join lateral (select version,name,trigger,enabled,conditions,actions from rule_versions
            where workspace_id=r.workspace_id and rule_id=r.id and created_at<=e.created_at order by version desc limit 1) v
            on v.trigger=e.trigger and v.enabled
          where e.workspace_id=$1 and e.key=$2`,[event.workspace_id,event.key]);
        for(const version of versions) {
          const definition=automationRule.safeParse({name:version.name,trigger:event.trigger,conditions:version.conditions,actions:version.actions,enabled:true});
          if(!definition.success||!matchesAutomation(definition.data.conditions,payload.data)) continue;
          const run=await first<{id:string}>(db,`insert into rule_runs(workspace_id,rule_id,version,event_key)
            values($1,$2,$3,$4) on conflict do nothing returning id`,[event.workspace_id,version.id,version.version,event.key]);
          if(run) await db.query(`insert into rule_action_runs(workspace_id,run_id,action_index,type)
            select $1,$2,ordinality-1,type from unnest($3::text[]) with ordinality a(type,ordinality)`,
            [event.workspace_id,run.id,definition.data.actions.map(action=>action.type)]);
        }
      }
      await db.query('update rule_events set processed_at=now() where workspace_id=$1 and key=$2',[event.workspace_id,event.key]);
    }
  });
}

async function sourceRecord(c:WorkspaceActor,event:Work,payload:AutomationPayload):Promise<Source> {
  const {db,w}=c;
  if(payload.taskId) {
    const task=await first<Source&{due:string;completed_on:string|null}>(db,`select t.owner_id,coalesce(t.lead_id,d.lead_id) lead_id,t.deal_id,t.due::text,t.completed_on
      from tasks t left join deals d on (d.workspace_id,d.id)=(t.workspace_id,t.deal_id)
      where t.workspace_id=$1 and t.id=$2 for share of t`,[w,payload.taskId]);
    if(!task||task.completed_on||task.due>c.date||(payload.due&&task.due!==payload.due)) throw new Skip('The source task is no longer due.');
    return task;
  }
  if(payload.dealId) {
    const deal=await first<Source&{stage:string}>(db,`select owner_id,lead_id,id deal_id,stage from deals where workspace_id=$1 and id=$2 for share`,[w,payload.dealId]);
    if(!deal||payload.stage&&deal.stage!==payload.stage) throw new Skip('The deal has moved on from the triggering stage.');
    return deal;
  }
  const lead=await first<Source&{priority:string}>(db,`select l.owner_id,l.id lead_id,null::uuid deal_id,
    score_priority((select coalesce(q.override_score,q.total) from qualifications q where q.workspace_id=$1 and q.lead_id=l.id
      order by q.created_at desc,q.id desc limit 1)) priority
    from leads l where l.workspace_id=$1 and l.status<>'Archived' and
    (($2::uuid is not null and l.id=$2) or ($3::uuid is not null and l.contact_id=$3)) for update of l`,
    [w,payload.leadId??null,payload.contactId??null]);
  if(!lead) throw new Skip('The source lead is unavailable or archived.');
  if(event.trigger==='Lead priority changed'&&lead.priority!==payload.priority) throw new Skip('Lead priority has changed since this event.');
  return lead;
}

async function applyAction(c:WorkspaceActor,event:Work,action:AutomationAction,payload:AutomationPayload):Promise<AutomationResult> {
  const {db,w}=c;
  if(action.type==='suppress_outreach') {
    const contact=await first<{permission:string}>(db,'select permission from contacts where workspace_id=$1 and id=$2 for share',[w,payload.contactId??null]);
    if(contact?.permission!=='Opted out') throw new Skip('There is no current confirmed opt-out for this contact.');
    const suppressed=await db.query(`insert into delivery_suppressions(workspace_id,version_id)
      select v.workspace_id,v.id from draft_versions v join drafts d on (d.workspace_id,d.id)=(v.workspace_id,v.draft_id)
      join leads l on (l.workspace_id,l.id)=(d.workspace_id,d.lead_id)
      join approvals a on (a.workspace_id,a.version_id)=(v.workspace_id,v.id) and a.action='outreach'
      left join deliveries sent on (sent.workspace_id,sent.version_id)=(v.workspace_id,v.id)
      where v.workspace_id=$1 and l.contact_id=$2 and v.channel='Email' and sent.version_id is null
      and not exists(select 1 from draft_versions newer where newer.workspace_id=v.workspace_id and newer.draft_id=v.draft_id and newer.version>v.version)
      on conflict do nothing`,[w,payload.contactId]);
    return {detail:`Outreach blocked. ${suppressed.rowCount} pending approved draft(s) marked suppressed.`};
  }
  if(event.depth>0&&action.type==='create_follow_up') throw new Skip('A workflow-created task cannot create another task through its due event.');
  const source=await sourceRecord(c,event,payload);
  const recipient=await first<{role:Role}>(db,'select role from memberships where workspace_id=$1 and user_id=$2 for share',[w,source.owner_id]);
  if(!recipient) throw new ApiError(409,'ASSIGNMENT','The assigned owner no longer belongs to the workspace.');
  const link=source.deal_id?'/pipeline?deal='+source.deal_id:source.lead_id?'/leads/'+source.lead_id:payload.taskId?'/tasks?task='+payload.taskId:'/tasks';
  if(action.type==='notify') {
    const result=required(await first<{id:string}>(db,'insert into notifications(workspace_id,user_id,title,href) values($1,$2,$3,$4) returning id',
      [w,source.owner_id,action.title,link]));
    return {...result,href:link,detail:'Notification sent to the assigned teammate.'};
  }
  if(action.type==='create_follow_up') {
    const due=new Date(Date.parse(c.date)+action.dueDays*86400000).toISOString().slice(0,10);
    const result=await createTask(c,{title:action.title,priority:action.priority,due,owner:source.owner_id,
      ...(source.deal_id?{dealId:source.deal_id}:{leadId:source.lead_id??undefined})},1);
    return {...result,href:'/tasks?task='+result.id,detail:'Assigned follow-up created.'};
  }
  if(!source.lead_id) throw new Skip('The source record has no linked lead.');
  const lead=await first<{owner_id:string;status:string;permission:string}>(db,`select l.owner_id,l.status,c.permission from leads l
    join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id) where l.workspace_id=$1 and l.id=$2 for update of l for share of c`,
    [w,source.lead_id]);
  if(!lead||lead.status==='Archived') throw new Skip('The linked lead is unavailable or archived.');
  if(action.type==='generate_draft') {
    if(lead.permission==='Opted out') throw new Skip('The contact opted out. Automated drafting was skipped.');
    const result=await enqueueJob(c,undefined,'draft',source.lead_id,
      {purpose:action.purpose,tone:action.tone,channel:'Email',automationActionId:event.id});
    return {...result,href:'/leads/'+source.lead_id+'?tab=drafts',detail:'Draft generation queued for human approval.'};
  }
  if(recipient.role==='representative'&&lead.owner_id!==source.owner_id) {
    throw new ApiError(409,'ASSIGNMENT','The assigned teammate cannot review this lead.');
  }
  const turn=await workflowSuggestion({...c,actor:source.owner_id,role:recipient.role},event.name,
    {kind:'update_lead',leadId:source.lead_id,fields:{[action.field]:action.value}});
  return {id:turn,href:'/assistant?turn='+turn,detail:'Lead update recommended for human confirmation.'};
}

export async function runNextAutomationAction() {
  return transaction(async db=>{
    await db.query("set local lock_timeout='2s'");
    const work=await first<Work>(db,`
      select a.id,a.action_index,a.cycle_attempts,n.id run_id,n.workspace_id,n.rule_id,v.name,v.actor_id,v.actions,e.trigger,e.payload,e.depth,
        e.created_at::text event_at,coalesce(w.demo_date,(now() at time zone w.timezone)::date)::text date
      from rule_action_runs a join rule_runs n on (n.workspace_id,n.id)=(a.workspace_id,a.run_id)
      join rule_versions v on (v.workspace_id,v.rule_id,v.version)=(n.workspace_id,n.rule_id,n.version)
      join rule_events e on (e.workspace_id,e.key)=(n.workspace_id,n.event_key) join workspaces w on w.id=n.workspace_id
      where w.deleting_at is null and (w.public_demo_expires_at is null or w.public_demo_expires_at>now())
        and a.state='Queued' and a.next_attempt_at<=now() order by a.next_attempt_at,n.created_at,a.action_index
      limit 1 for update of n,a skip locked`);
    if(!work) return false;
    const w=work.workspace_id;
    if(!await workingWorkspace(db,w,true)) return false;
    await db.query('savepoint apply_automation_action');
    try {
      const enabled=await first(db,`select 1 from rules where workspace_id=$1 and id=$2 and enabled
        and enabled_since<=$3::timestamptz for share`,[w,work.rule_id,work.event_at]);
      if(!enabled) throw new Skip('The rule was disabled for this event.');
      const actor=await first(db,"select 1 from memberships where workspace_id=$1 and user_id=$2 and role='owner' for share",[w,work.actor_id]);
      if(!actor) throw new ApiError(403,'WORKFLOW_OWNER','The rule version author no longer has owner access.');
      const action=automationAction.parse(work.actions[work.action_index]);
      const result=await applyAction({db,w,actor:work.actor_id,date:work.date,role:'owner'},work,action,automationPayload.parse(work.payload));
      await db.query(`update rule_action_runs set state='Complete',attempts=attempts+1,finished_at=now(),error=null,result=$3
        where workspace_id=$1 and id=$2`,[w,work.id,result]);
      await audit(db,w,work.actor_id,'Automation action completed',work.id,{runId:work.run_id,type:action.type,effectId:result.id});
    } catch(error) {
      await db.query('rollback to savepoint apply_automation_action');
      const skipped=error instanceof Skip;
      const attempts=work.cycle_attempts+1;
      const retry=!skipped&&attempts<3;
      const message=error instanceof ApiError||skipped?error.message:'The action could not be completed. Retry after checking the triggering record.';
      await db.query(`update rule_action_runs set state=$3,attempts=attempts+1,cycle_attempts=$4,
        error=$5,next_attempt_at=now()+$6::int*interval '1 second',finished_at=case when $3='Queued' then null else now() end
        where workspace_id=$1 and id=$2`,
        [w,work.id,skipped?'Skipped':retry?'Queued':'Failed',attempts,message,retry?2**(attempts-1):0]);
    }
    await db.query('release savepoint apply_automation_action');
    await db.query(`update rule_runs n set state=totals.state,attempts=totals.attempts,error=totals.error,effect_id=totals.effect
      from (select case when bool_or(state='Queued') then 'Queued' when bool_or(state='Failed') then 'Failed'
        when bool_or(state='Complete') then 'Complete' else 'Skipped' end state,
        sum(attempts)::int attempts,min(error) filter(where state<>'Complete') error,
        (array_agg((result->>'id')::uuid order by action_index) filter(where result->>'id' is not null))[1] effect
        from rule_action_runs where workspace_id=$1 and run_id=$2) totals where n.workspace_id=$1 and n.id=$2`,[w,work.run_id]);
    return true;
  });
}

let busy:Promise<void>|undefined;
export function processAutomation() {
  busy??=(async()=>{
    await dispatchAutomationEvents();
    for(let index=0;index<12;index++) {
      if(!await runNextAutomationAction()) break;
    }
  })().catch(error=>logEvent('workflow_worker_error',{code:errorCode(error)}))
    .finally(()=>{busy=undefined;});
  return busy;
}

export function pendingAutomationWork() { return busy; }
