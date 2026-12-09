import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,expect,it } from 'vitest';
import supertest from 'supertest';
import { createApp } from '../apps/api/src/http';
import { first,pool,transaction } from '../apps/api/src/db';
import { removeFixtureWorkspace } from './fixtures';

const api=supertest(createApp());
const root='/api/v1';
let sandbox='',other='',owner='',viewer='',rep='',leadId='';
const path=(suffix:string,w=sandbox)=>root+'/workspaces/'+w+suffix;

async function login(email:string) {
  const response=await fetch((process.env.LOCAL_AUTH_URL||'http://127.0.0.1:55431')+'/token?grant_type=password',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:process.env.DEMO_PASSWORD||'LeadForge-demo-2026!'}),
  });
  if(!response.ok)throw new Error('Start and seed the local stack.');
  return 'Bearer '+(await response.json() as {access_token:string}).access_token;
}
beforeAll(async()=>{
  owner=await login('umar.demo@example.test');
  viewer=await login('owner.second@example.test');
  const otherResponse=await api.get(root+'/workspaces').set('Authorization',viewer).expect(200);
  other=otherResponse.body.find((item:{name:string})=>item.name==='Second Studio').id;
  sandbox=(await api.post(root+'/workspaces').set('Authorization',owner).send({name:'QA API '+randomUUID().slice(0,8)}).expect(201)).body.id;
  const email='noah.demo@example.test';
  rep=await login(email);
  const invitation=await api.post(path('/invitations')).set('Authorization',owner).send({email,role:'representative'}).expect(201);
  await api.post(root+'/invitations/accept').set('Authorization',rep).send({token:invitation.body.token}).expect(200);
  leadId=(await api.post(path('/leads')).set('Authorization',owner).send({name:'Taylor Yan',company:'Demo Project',email:'taylor@example.test',permission:'Permitted'}).expect(201)).body.id;
});
afterAll(async()=>{if(sandbox)await removeFixtureWorkspace(sandbox);await pool.end();});

it('requires the current approval and records one simulated delivery across retries',async()=>{
  const draft=(await api.post(path('/leads/'+leadId+'/drafts')).set('Authorization',owner).send({subject:'Project scope',body:'Hello Taylor'}).expect(201)).body.id;
  const review={recipient:'taylor@example.test',version:1,subject:'Project scope'};
  const delivery=()=>api.post(path('/actions/'+draft+'/deliver')).set('Authorization',owner).send({...review,confirmed:true});
  await delivery().expect(409);
  await api.post(path('/actions/'+draft+'/approve')).set('Authorization',owner).send(review).expect(200);
  await Promise.all([delivery().expect(200),delivery().expect(200)]);
  const lead=await api.get(path('/leads/'+leadId)).set('Authorization',owner).expect(200);
  expect(lead.body.activities.filter((item:{source:string})=>item.source==='Simulated delivery')).toHaveLength(1);
  const newVersion=await api.patch(path('/drafts/'+draft)).set('Authorization',owner).send({subject:'Updated project scope',body:'Hello again Taylor'}).expect(200);
  const version=await api.get(path('/drafts/'+newVersion.body.id)).set('Authorization',owner).expect(200);
  expect(version.body).toMatchObject({version:2,approved_at:null});
  await delivery().expect(409);
});

it('indexes documents and cites only sources from the active workspace',async()=>{
  const doc=await api.post(path('/documents')).set('Authorization',owner).send({name:'handbook.md',body:'The Aurora handover checklist includes a staging sign-off and written acceptance.'}).expect(202);
  const id=doc.body.id;
  await expect.poll(async()=>{
    const list=await api.get(path('/documents')).set('Authorization',owner).expect(200);
    return list.body.find((item:{id:string})=>item.id===id)?.state;
  },{timeout:8000,interval:300}).toBe('Indexed');
  const ask=(w:string,token:string)=>api.post(path('/ai/chat',w)).set('Authorization',token).send({question:'What does the Aurora checklist require?'}).expect(200);
  expect((await ask(sandbox,owner)).body.citations[0]).toMatchObject({documentId:id,part:1});
  expect((await ask(other,viewer)).body.citations).toEqual([]);
  await api.get(path('/documents/'+id+'/chunks/1',other)).set('Authorization',viewer).expect(404);
  await api.get(path('/documents/'+id+'/chunks/1')).set('Authorization',owner).expect(200);
  await api.delete(path('/documents/'+id)).set('Authorization',owner).expect(202);
  expect((await ask(sandbox,owner)).body.citations).toEqual([]);
});

it('scopes reply analysis to incoming messages and applies one current review by the assigned rep',async()=>{
  const assigned=(await api.post(path('/leads')).set('Authorization',rep)
    .send({name:'Sam Lee',company:'New Project',email:'sam.reply@example.test'}).expect(201)).body.id;
  const body='  We need a redesign. Our budget is USD 4,000. We need it within six weeks.  ';
  const record=(direction:string,target=assigned)=>api.post(path('/activities')).set('Authorization',owner).send({
    leadId:target,title:'Project reply',body,direction,occurredAt:'2026-11-24T22:10:00Z',
  }).expect(201);
  const outgoing=(await record('Outgoing')).body.id;
  const restricted=(await record('Incoming',leadId)).body.id;
  const incoming=(await record('Incoming')).body;
  expect(incoming).toMatchObject({direction:'Incoming',date:'2026-11-25',occurred_at:'2026-11-24T22:10:00.000Z',body});
  const analysisPath=(activity:string,w=sandbox)=>path('/activities/'+activity+'/reply-analysis',w);
  const enqueue=(activity:string)=>api.post(analysisPath(activity)).set('Authorization',rep).set('Idempotency-Key',randomUUID()).send({});
  await enqueue(outgoing).expect(404);
  await enqueue(restricted).expect(404);
  await api.get(analysisPath(incoming.id,other)).set('Authorization',viewer).expect(404);
  const jobs=await Promise.all([enqueue(incoming.id).expect(202),enqueue(incoming.id).expect(202)]);
  const jobId=jobs[0].body.id;
  expect(jobs[1].body.id).toBe(jobId);
  const read=()=>api.get(analysisPath(incoming.id)).set('Authorization',rep).expect(200);
  await expect.poll(async()=>(await read()).body.job.state,{timeout:8000,interval:300}).toBe('complete');
  const extracted=(await read()).body;
  expect(extracted.job.result.analysis).toMatchObject({
    requirements:'We need a redesign.',budget:{amount:4000,currency:'USD',quote:'Our budget is USD 4,000.'},timeline:'within six weeks',objections:null,
  });
  await api.patch(path('/leads/'+assigned)).set('Authorization',owner).send({timeline:'Earlier estimate'}).expect(200);
  const review=(version:string,fields:string[])=>api.post(analysisPath(incoming.id)+'/review').set('Authorization',rep).send({jobId,version,fields});
  await review(extracted.version,['budget']).expect(409);
  const current=(await read()).body.version;
  await review(current,['objections']).expect(422);
  await Promise.all([review(current,['budget']).expect(200),review(current,['budget']).expect(200)]);
  const lead=(await api.get(path('/leads/'+assigned)).set('Authorization',rep).expect(200)).body;
  expect(lead.confirmed).toEqual({budget:4000,budgetMax:4000,currency:'USD',timeline:'Earlier estimate'});
  expect(lead.activities.filter((item:{title:string})=>item.title==='Reply reviewed')).toHaveLength(1);
  expect((await read()).body.review.fields).toEqual(['budget']);
});

it('confirms an evidence-backed opt-out once and suppresses approved delivery',async()=>{
  const recipient='casey.outreach@example.test';
  const assigned=(await api.post(path('/leads')).set('Authorization',rep)
    .send({name:'Casey Smith',company:'Opt-out Demo',email:recipient,permission:'Permitted'}).expect(201)).body.id;
  const subject='Approved follow-up';
  const draft=(await api.post(path('/leads/'+assigned+'/drafts')).set('Authorization',owner)
    .send({subject,body:'Thanks for the discussion.'}).expect(201)).body.id;
  const approval={recipient,version:1,subject};
  await api.post(path('/actions/'+draft+'/approve')).set('Authorization',owner).send(approval).expect(200);

  const record=async(body:string,direction='Incoming',target=assigned)=>(await api.post(path('/activities'))
    .set('Authorization',owner).send({leadId:target,title:'Project reply',body,direction,occurredAt:'2026-11-24T22:10:00Z'})
    .expect(201)).body.id as string;
  const quote='Please stop contacting me.';
  const incoming=await record('Thank you for your time. '+quote);
  const repeated=await record('Remove me from your mailing list.');
  const outgoing=await record(quote,'Outgoing');
  const unassigned=await record(quote,'Incoming',leadId);
  const ordinary=await record('Please send me the quote.');
  const replyPath='/activities/'+incoming+'/reply-analysis';
  const read=()=>api.get(path(replyPath)).set('Authorization',rep).expect(200);
  const confirm=(activity:string,actor=rep,workspace=sandbox,confirmed=true)=>api.post(path('/activities/'+activity+'/opt-out',workspace))
    .set('Authorization',actor).send({confirmed});

  expect((await read()).body).toMatchObject({permission:'Permitted',optOutQuote:quote,job:null});
  await confirm(incoming,rep,sandbox,false).expect(422);
  await confirm(ordinary).expect(422);
  await confirm(outgoing).expect(404);
  await confirm(unassigned).expect(404);
  await confirm(incoming,viewer).expect(404);
  await confirm(incoming,viewer,other).expect(404);
  expect((await read()).body.permission).toBe('Permitted');

  const confirmations=await Promise.all([confirm(incoming).expect(200),confirm(incoming).expect(200)]);
  const contact=confirmations[0].body.id;
  expect(confirmations[1].body).toEqual({id:contact,permission:'Opted out'});
  await confirm(repeated).expect(200);
  expect((await read()).body).toMatchObject({permission:'Opted out',optOutQuote:quote});
  const lead=(await api.get(path('/leads/'+assigned)).set('Authorization',rep).expect(200)).body;
  expect(lead.permission).toBe('Opted out');
  expect(lead.activities.filter((item:{source:string})=>item.source==='Outreach opt-out')).toHaveLength(1);
  const audit=await pool.query(`select details from leadforge.audit
    where workspace_id=$1 and entity_id=$2 and action='Outreach opt-out confirmed'`,[sandbox,contact]);
  expect(audit.rows).toEqual([{details:{activityId:incoming,leadId:assigned}}]);
  const events=await pool.query(`select key from leadforge.rule_events
    where workspace_id=$1 and trigger='Outreach opt-out' and payload->>'contactId'=$2`,[sandbox,contact]);
  expect(events.rowCount).toBe(1);

  await api.patch(path('/leads/'+assigned)).set('Authorization',owner)
    .send({permission:'Permitted',expectedPermission:'Opted out'}).expect(409);
  await api.patch(path('/contacts/'+contact)).set('Authorization',owner)
    .send({name:'Casey Smith',email:recipient,title:null,phone:null,notes:'',permission:'Permitted'}).expect(409);
  await api.patch(path('/leads/'+assigned)).set('Authorization',rep).send({brief:'Keep this CRM note.'}).expect(200);
  const blocked=await api.post(path('/actions/'+draft+'/deliver')).set('Authorization',owner).send({...approval,confirmed:true}).expect(422);
  expect(blocked.body.error.message).toMatch(/opted out/);
  const version=(await api.get(path('/drafts/'+draft)).set('Authorization',owner).expect(200)).body;
  expect(version.approved_at).toBeTruthy();
  expect(version.delivered_at).toBeNull();
});

it('suppresses a delivery request waiting on a concurrent permission change',async()=>{
  const recipient='waiting.outreach@example.test';
  const lead=(await api.post(path('/leads')).set('Authorization',owner)
    .send({name:'Alex Kim',company:'Queue Demo',email:recipient,permission:'Permitted'}).expect(201)).body.id;
  const approval={recipient,version:1,subject:'Pending follow-up'};
  const draft=(await api.post(path('/leads/'+lead+'/drafts')).set('Authorization',owner)
    .send({subject:approval.subject,body:'Thanks for your time.'}).expect(201)).body.id;
  await api.post(path('/actions/'+draft+'/approve')).set('Authorization',owner).send(approval).expect(200);

  const {pending}=await transaction(async db=>{
    const locker=await first<{pid:number}>(db,'select pg_backend_pid() pid');
    await db.query("update contacts set permission='Opted out' where workspace_id=$1 and email=$2",[sandbox,recipient]);
    const pending=api.post(path('/actions/'+draft+'/deliver')).set('Authorization',owner)
      .send({...approval,confirmed:true}).then(response=>response);
    await expect.poll(async()=>{
      const result=await pool.query('select exists(select 1 from pg_stat_activity where $1=any(pg_blocking_pids(pid))) as waiting',[locker?.pid]);
      return result.rows[0].waiting;
    },{timeout:5000}).toBe(true);
    return {pending};
  });
  const blocked=await pending;
  expect(blocked.status).toBe(422);
  expect(blocked.body.error.message).toMatch(/opted out/);
  const deliveries=await pool.query('select version_id from leadforge.deliveries where workspace_id=$1 and version_id=$2',[sandbox,draft]);
  expect(deliveries.rowCount).toBe(0);
});

it('records one rule effect for one task event and retains the rule version',async()=>{
  const rule=await api.post(path('/rules')).set('Authorization',owner)
    .send({name:'QA reminder notification',trigger:'Task due',action:'Notify owner'}).expect(200);
  const workspaces=await api.get(root+'/workspaces').set('Authorization',owner).expect(200);
  const due=workspaces.body.find((item:{id:string})=>item.id===sandbox).date;
  await api.post(path('/tasks')).set('Authorization',owner).send({title:'Review staging',priority:'Medium',due,leadId}).expect(201);
  await expect.poll(async()=>{
    const data=await api.get(path('/rules')).set('Authorization',owner).expect(200);
    return data.body.history[0]?.state;
  },{timeout:8000,interval:300}).toBe('Complete');
  await api.put(path('/rules/'+rule.body.id)).set('Authorization',owner)
    .send({name:'QA reminder revised',trigger:'Task due',action:'Notify owner',enabled:false}).expect(200);
  const rules=await api.get(path('/rules')).set('Authorization',owner).expect(200);
  expect(rules.body.items[0].version).toBe(2);
  expect(rules.body.history).toHaveLength(1);
  expect(rules.body.history[0]).toMatchObject({version:1,attempts:1,state:'Complete'});
  const notifications=await api.get(path('/notifications')).set('Authorization',owner).expect(200);
  expect(notifications.body).toHaveLength(1);
  await api.post(path('/runs/'+rules.body.history[0].id+'/retry')).set('Authorization',owner).send({}).expect(409);
});
