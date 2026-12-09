import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,expect,it } from 'vitest';
import supertest from 'supertest';
import type { AutomationRule,AutomationRun } from '@leadforge/shared';
import { createApp } from '../apps/api/src/http';
import { pool,transaction } from '../apps/api/src/db';
import { dispatchAutomationEvents,runNextAutomationAction } from '../apps/worker/src/automation';
import { removeFixtureWorkspace } from './fixtures';

const api=supertest(createApp());
const root='/api/v1';
const workspaces:string[]=[];
interface Actor {id:string;token:string}
let owner:Actor,rep:Actor,viewer:Actor;
async function login(email:string):Promise<Actor> {
  const response=await fetch((process.env.LOCAL_AUTH_URL||'http://127.0.0.1:55431')+'/token?grant_type=password',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:process.env.DEMO_PASSWORD||'LeadForge-demo-2026!'}),
  });
  expect(response.ok).toBe(true);
  const data=await response.json();
  return {id:data.user.id,token:'Bearer '+data.access_token};
}
beforeAll(async()=>{
  [owner,rep,viewer]=await Promise.all([
    login('umar.demo@example.test'),login('noah.demo@example.test'),login('owner.second@example.test'),
  ]);
});
afterAll(async()=>{try {for(const w of workspaces) await removeFixtureWorkspace(w);} finally {await pool.end();}});

const path=(w:string,route:string)=>root+'/workspaces/'+w+route;
async function workspace(withRep=false) {
  const w=(await api.post(root+'/workspaces').set('Authorization',owner.token).send({name:'QA API '+randomUUID()}).expect(201)).body.id as string;
  workspaces.push(w);
  if(withRep) {
    const invitation=await api.post(path(w,'/invitations')).set('Authorization',owner.token)
      .send({email:'noah.demo@example.test',role:'representative'}).expect(201);
    await api.post(root+'/invitations/accept').set('Authorization',rep.token).send({token:invitation.body.token}).expect(200);
  }
  return w;
}
const createRule=async(w:string,rule:AutomationRule)=>(await api.post(path(w,'/rules')).set('Authorization',owner.token)
  .send(rule).expect(200)).body.id as string;
const rules=(w:string)=>api.get(path(w,'/rules')).set('Authorization',owner.token).expect(200);
async function history(w:string,name:string,state:AutomationRun['state']) {
  let found:AutomationRun|undefined;
  await expect.poll(async()=>{
    const response=await rules(w);
    found=response.body.history.find((run:AutomationRun)=>run.name===name);
    return found?.state;
  },{timeout:13000,interval:220}).toBe(state);
  return found!;
}
async function lead(w:string,assigned=owner,permission='Permitted') {
  const {body}=await api.post(path(w,'/leads')).set('Authorization',owner.token).send({
    name:'Casey Workflow',company:'Test Company',email:'workflow-'+randomUUID().slice(0,8)+'@example.test',owner:assigned.id,permission,
    brief:'We need a website redesign for USD 6,000 within four weeks. Please send a proposal.',
  }).expect(201);
  return body.id as string;
}
async function qualify(w:string,leadId:string) {
  const job=(await api.post(path(w,'/ai/qualify')).set('Authorization',owner.token).set('Idempotency-Key',randomUUID()).send({leadId}).expect(202)).body.id;
  await waitJob(w,job);
  return job as string;
}
async function waitJob(w:string,job:string) {
  await expect.poll(async()=>(await api.get(path(w,'/jobs/'+job)).set('Authorization',owner.token).expect(200)).body.state,
    {timeout:12000,interval:220}).toBe('complete');
}
async function stage(w:string,deal:string,value:string) {
  const current=(await api.get(path(w,'/deals/'+deal)).set('Authorization',owner.token).expect(200)).body;
  await api.patch(path(w,'/deals/'+deal+'/stage')).set('Authorization',owner.token).send({stage:value,version:current.version}).expect(200);
}
async function message(w:string,leadId:string,text:string) {
  const saved=await api.post(path(w,'/activities')).set('Authorization',owner.token).send({
    leadId,body:text,title:'Fixture customer reply',direction:'Incoming',occurredAt:'2026-11-24T12:00:00Z',
  }).expect(201);
  return saved.body.id as string;
}
async function analyze(w:string,activity:string) {
  const job=(await api.post(path(w,'/activities/'+activity+'/reply-analysis')).set('Authorization',owner.token)
    .set('Idempotency-Key',randomUUID()).send({}).expect(202)).body.id as string;
  await waitJob(w,job);
  return job;
}

it('matches qualification and priority conditions, preserves versions, and deduplicates replayed events across workers',async()=>{
  const w=await workspace(true);
  const leadId=await lead(w,rep);
  const qualified:AutomationRule={name:'Priority qualification review',trigger:'Lead qualification completed',enabled:true,
    conditions:[{field:'score',op:'gte',value:75},{field:'coverage',op:'gte',value:4}],
    actions:[{type:'create_follow_up',title:'Review new qualification',dueDays:1,priority:'High'}]};
  const ruleId=await createRule(w,qualified);
  await createRule(w,{...qualified,name:'Ignore incomplete evidence',conditions:[{field:'coverage',op:'gte',value:5}]});
  await createRule(w,{name:'Reprioritized notification',trigger:'Lead priority changed',enabled:true,
    conditions:[{field:'previousPriority',op:'eq',value:'High'},{field:'priority',op:'eq',value:'Medium'}],
    actions:[{type:'notify',title:'Qualification moved to medium priority'}]});
  await api.post(path(w,'/rules')).set('Authorization',rep.token).send(qualified).expect(403);
  await api.get(path(w,'/rules')).set('Authorization',rep.token).expect(403);
  await api.put(path(w,'/rules/'+ruleId)).set('Authorization',viewer.token).send(qualified).expect(404);
  await api.post(path(w,'/rules')).set('Authorization',owner.token)
    .send({...qualified,conditions:[{field:'stage',op:'eq',value:'Negotiation'}]}).expect(422);
  const q=await qualify(w,leadId);
  const run=await history(w,qualified.name,'Complete');
  expect(run.source).toMatchObject({leadId,coverage:4,priority:'High'});
  expect(run.actions[0]).toMatchObject({type:'create_follow_up',state:'Complete',attempts:1});
  const currentTasks=await pool.query(`select owner_id,automation_depth from leadforge.tasks where workspace_id=$1 and title='Review new qualification'`,[w]);
  expect(currentTasks.rows).toEqual([{owner_id:rep.id,automation_depth:1}]);
  await pool.query('update leadforge.rule_events set processed_at=null where workspace_id=$1 and key=$2',[w,run.eventKey]);
  await Promise.all([dispatchAutomationEvents(),dispatchAutomationEvents()]);
  expect((await pool.query('select 1 from leadforge.rule_runs where workspace_id=$1 and event_key=$2',[w,run.eventKey])).rowCount).toBe(1);
  expect((await pool.query(`select 1 from leadforge.tasks where workspace_id=$1 and title='Review new qualification'`,[w])).rowCount).toBe(1);
  await api.post(path(w,'/leads/'+leadId+'/override')).set('Authorization',owner.token)
    .send({qualificationId:q,score:60,reason:'Fixture reprioritization'}).expect(200);
  expect((await history(w,'Reprioritized notification','Complete')).source).toMatchObject({priority:'Medium',previousPriority:'High'});
  await api.put(path(w,'/rules/'+ruleId)).set('Authorization',owner.token).send({...qualified,enabled:false,expectedVersion:1}).expect(200);
  await api.put(path(w,'/rules/'+ruleId)).set('Authorization',owner.token).send({...qualified,expectedVersion:1}).expect(409);
  const versions=await api.get(path(w,'/rules/'+ruleId+'/versions')).set('Authorization',owner.token).expect(200);
  expect(versions.body.map((item:{version:number;enabled:boolean})=>[item.version,item.enabled])).toEqual([[2,false],[1,true]]);
  await qualify(w,leadId);
  await dispatchAutomationEvents();
  const recorded:AutomationRun[]=(await rules(w)).body.history;
  expect(recorded.filter(item=>item.name===qualified.name)).toHaveLength(1);
  expect(recorded.some(item=>item.name==='Ignore incomplete evidence')).toBe(false);
});

it('retries only the failed action of a partially successful deal workflow',async()=>{
  const w=await workspace(true);
  const leadId=await lead(w,rep);
  await api.patch(path(w,'/leads/'+leadId)).set('Authorization',owner.token).send({status:'Qualified',timeline:'Eight weeks'}).expect(200);
  const deal=(await api.post(path(w,'/leads/'+leadId+'/convert')).set('Authorization',owner.token).set('Idempotency-Key',randomUUID())
    .send({title:'Fixture deal',amount:1000}).expect(201)).body.id;
  const name='Negotiation workflow with independent actions';
  await createRule(w,{name,trigger:'Deal stage changed',enabled:true,conditions:[{field:'stage',op:'eq',value:'Negotiation'}],actions:[
    {type:'notify',title:'Negotiation started'},
    {type:'recommend_update',field:'timeline',value:'Eight weeks'},
    {type:'create_follow_up',title:'Follow up on negotiation',dueDays:2,priority:'High'},
  ]});
  await stage(w,deal,'Proposal');
  await dispatchAutomationEvents();
  expect((await rules(w)).body.history).toHaveLength(0);
  await stage(w,deal,'Negotiation');
  const failed=await history(w,name,'Failed');
  expect(failed.actions.map(item=>[item.state,item.attempts])).toEqual([['Complete',1],['Failed',3],['Complete',1]]);
  expect(failed.actions[1].error).toContain('already match');
  expect(failed.actions[1].retryable).toBe(true);
  await api.post(path(w,'/runs/'+failed.id+'/retry')).set('Authorization',rep.token).expect(403);
  await api.patch(path(w,'/leads/'+leadId)).set('Authorization',owner.token).send({timeline:'Twelve weeks'}).expect(200);
  const attempts=await Promise.all([1,2].map(()=>api.post(path(w,'/runs/'+failed.id+'/retry')).set('Authorization',owner.token).send({})));
  expect(attempts.map(response=>response.status).sort()).toEqual([202,409]);
  const complete=await history(w,name,'Complete');
  expect(complete.actions.map(item=>[item.state,item.attempts])).toEqual([['Complete',1],['Complete',4],['Complete',1]]);
  expect((await pool.query("select 1 from leadforge.notifications where workspace_id=$1 and title='Negotiation started'",[w])).rowCount).toBe(1);
  expect((await pool.query("select 1 from leadforge.tasks where workspace_id=$1 and title='Follow up on negotiation'",[w])).rowCount).toBe(1);
  const turn=complete.actions[1].result!.id;
  await api.get(path(w,'/assistant/turns/'+turn)).set('Authorization',owner.token).expect(404);
  const review=(await api.get(path(w,'/assistant/turns/'+turn)).set('Authorization',rep.token).expect(200)).body.action;
  expect(review).toMatchObject({kind:'update_lead',state:'pending',target:{id:leadId}});
  expect((await api.get(path(w,'/leads/'+leadId)).set('Authorization',rep.token).expect(200)).body.confirmed.timeline).toBe('Twelve weeks');
  await api.post(path(w,'/assistant/actions/'+review.id)).set('Authorization',rep.token).send({decision:'confirm',confirmed:true}).expect(200);
  expect((await api.get(path(w,'/leads/'+leadId)).set('Authorization',rep.token).expect(200)).body.confirmed.timeline).toBe('Eight weeks');
});

it('recovers a durable action after an interrupted database transaction and skips work from a disabled rule',async()=>{
  const w=await workspace();
  const leadId=await lead(w);
  const definition:AutomationRule={name:'Recover an interrupted action',trigger:'Lead qualification completed',enabled:true,conditions:[],
    actions:[{type:'create_follow_up',title:'Only the committed task',priority:'Medium',dueDays:1}]};
  const rule=await createRule(w,definition);
  async function schedule(key:string) {
    return transaction(async db=>{
      await db.query("insert into rule_events(workspace_id,key,trigger,payload,processed_at) values($1,$2,$3,$4,now())",
        [w,key,definition.trigger,{leadId}]);
      const result=await db.query<{id:string}>(`insert into rule_runs(workspace_id,rule_id,version,event_key)
        select workspace_id,id,current_version,$3 from rules where workspace_id=$1 and id=$2 returning id`,[w,rule,key]);
      const run=result.rows[0].id;
      await db.query(`insert into rule_action_runs(workspace_id,run_id,action_index,type,next_attempt_at)
        values($1,$2,0,'create_follow_up',now()+interval '10 minutes')`,[w,run]);
      return run;
    });
  }
  const run=await schedule('fixture-recovery:'+randomUUID());
  const interrupted=await pool.connect();
  try {
    await interrupted.query('begin');
    await interrupted.query('select 1 from leadforge.rule_runs where workspace_id=$1 and id=$2 for update',[w,run]);
    await pool.query('update leadforge.rule_action_runs set next_attempt_at=now() where workspace_id=$1 and run_id=$2',[w,run]);
    await interrupted.query(`insert into leadforge.tasks(workspace_id,owner_id,title,priority,due,created_on)
      values($1,$2,'Only the committed task','Medium',current_date,current_date)`,[w,owner.id]);
    await interrupted.query("update leadforge.rule_action_runs set state='Complete' where workspace_id=$1 and run_id=$2",[w,run]);
    expect((await pool.query("select 1 from leadforge.tasks where workspace_id=$1 and title='Only the committed task'",[w])).rowCount).toBe(0);
  } finally {
    interrupted.release(true);
  }
  await Promise.all([runNextAutomationAction(),runNextAutomationAction()]);
  expect((await history(w,definition.name,'Complete')).actions[0].attempts).toBe(1);
  expect((await pool.query("select 1 from leadforge.tasks where workspace_id=$1 and title='Only the committed task'",[w])).rowCount).toBe(1);
  const disabledRun=await schedule('fixture-disable:'+randomUUID());
  await api.put(path(w,'/rules/'+rule)).set('Authorization',owner.token).send({...definition,enabled:false,expectedVersion:1}).expect(200);
  await pool.query('update leadforge.rule_action_runs set next_attempt_at=now() where workspace_id=$1 and run_id=$2',[w,disabledRun]);
  const disabled=await history(w,definition.name,'Skipped');
  expect(disabled.actions[0].error).toContain('disabled');
  expect((await pool.query("select 1 from leadforge.tasks where workspace_id=$1 and title='Only the committed task'",[w])).rowCount).toBe(1);
});

it('allows reminders on workflow-created tasks while stopping recursive task creation',async()=>{
  const w=await workspace();
  const name='Bounded task workflow';
  await createRule(w,{name,trigger:'Task due',enabled:true,conditions:[{field:'taskPriority',op:'eq',value:'High'}],actions:[
    {type:'create_follow_up',title:'Child reminder task',priority:'High',dueDays:0},
    {type:'notify',title:'A high-priority task is due'},
  ]});
  await api.post(path(w,'/tasks')).set('Authorization',owner.token).send({title:'Original overdue task',priority:'High',due:'2026-11-23'}).expect(201);
  await expect.poll(async()=>{
    const feed=await rules(w);
    return feed.body.history.filter((run:AutomationRun)=>run.name===name&&run.state==='Complete').length;
  },{timeout:13000,interval:250}).toBe(2);
  const runs:AutomationRun[]=(await rules(w)).body.history;
  expect(runs.flatMap(run=>run.actions).filter(item=>item.type==='create_follow_up').map(item=>item.state).sort()).toEqual(['Complete','Skipped']);
  expect((await pool.query("select 1 from leadforge.tasks where workspace_id=$1 and title='Child reminder task'",[w])).rowCount).toBe(1);
  expect((await api.get(path(w,'/notifications')).set('Authorization',owner.token).expect(200)).body).toHaveLength(2);
});

it('drafts from a proposal request without approval and suppresses pending outreach after a confirmed opt-out',async()=>{
  const w=await workspace();
  const leadId=await lead(w);
  await createRule(w,{name:'Proposal request workflow',trigger:'Conversation analysis completed',enabled:true,
    conditions:[{field:'proposalRequested',op:'eq',value:true}],actions:[{type:'generate_draft',purpose:'Proposal',tone:'Professional'}]});
  await createRule(w,{name:'Consent suppression workflow',trigger:'Outreach opt-out',enabled:true,
    conditions:[],actions:[{type:'suppress_outreach'}]});
  const quote=await message(w,leadId,'> Can you send me a proposal?\nMy earlier email is quoted above.');
  await analyze(w,quote);
  const incoming=await message(w,leadId,'Thanks for the discussion. Could you send me a proposal?');
  await analyze(w,incoming);
  const run=await history(w,'Proposal request workflow','Complete');
  expect(run.source).toMatchObject({activityId:incoming,proposalRequested:true});
  const draftId=run.actions[0].result!.id!;
  await waitJob(w,draftId);
  const draft=(await api.get(path(w,'/drafts/'+draftId)).set('Authorization',owner.token).expect(200)).body;
  expect(draft).toMatchObject({purpose:'Proposal',approved_at:null,delivered_at:null});
  const approval={recipient:draft.recipient,version:draft.version,subject:draft.subject};
  const deliver=()=>api.post(path(w,'/actions/'+draftId+'/deliver')).set('Authorization',owner.token).send({...approval,confirmed:true});
  await deliver().expect(409);
  await api.post(path(w,'/actions/'+draftId+'/approve')).set('Authorization',owner.token).send(approval).expect(200);
  const optOut=await message(w,leadId,'Please stop contacting me.');
  await api.post(path(w,'/activities/'+optOut+'/opt-out')).set('Authorization',owner.token).send({confirmed:true}).expect(200);
  await deliver().expect(422);
  expect((await history(w,'Consent suppression workflow','Complete')).actions[0].result?.detail).toContain('1 pending approved draft');
  const after=(await api.get(path(w,'/drafts/'+draftId)).set('Authorization',owner.token).expect(200)).body;
  expect(after.approved_at).toBeTruthy();
  expect(after.suppressed_at).toBeTruthy();
  expect(after.delivered_at).toBeNull();
  const later=await message(w,leadId,'Please send me a proposal.');
  await analyze(w,later);
  await expect.poll(async()=>{
    const feed=await rules(w);
    return feed.body.history.find((item:AutomationRun)=>item.source.activityId===later)?.actions[0].state;
  },{timeout:10000,interval:250}).toBe('Skipped');
  expect((await pool.query("select 1 from leadforge.jobs where workspace_id=$1 and kind='draft'",[w])).rowCount).toBe(1);
});
