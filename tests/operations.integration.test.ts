import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { afterAll,beforeAll,expect,it,vi } from 'vitest';
import supertest from 'supertest';
import { createApp } from '../apps/api/src/http';
import { meterPool,pool,transaction } from '../apps/api/src/db';
import { removeFixtureWorkspace } from './fixtures';
import { trackAi } from '../apps/api/src/services/ai-usage';
import { providerCompletion } from '../apps/worker/src/providers';

const app=supertest(createApp()),root='/api/v1',workspaces:string[]=[];
type Person={id:string;bearer:string};
let owner:Person,rep:Person,outsider:Person;
const api=(w:string,method:'get'|'post'|'patch',path:string,person=owner)=>app[method](root+'/workspaces/'+w+path).set('Authorization',person.bearer);
beforeAll(async()=>{
  [owner,rep,outsider]=await Promise.all(['umar.demo@example.test','noah.demo@example.test','owner.second@example.test'].map(async email=>{
    const response=await fetch((process.env.LOCAL_AUTH_URL||'http://127.0.0.1:55431')+'/token?grant_type=password',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:process.env.DEMO_PASSWORD||'LeadForge-demo-2026!'}),
    });
    expect(response.ok).toBe(true);
    const session=await response.json();
    return {id:session.user.id,bearer:'Bearer '+session.access_token};
  }));
});
afterAll(async()=>{
  try {for(const w of workspaces) await removeFixtureWorkspace(w);}
  finally {await Promise.all([pool.end(),meterPool.end()]);}
});
async function workspace(withRep=false,person=owner) {
  const {body}=await app.post(root+'/workspaces').set('Authorization',person.bearer).send({name:'QA API Week 11 '+randomUUID()}).expect(201);
  const w=body.id as string;
  workspaces.push(w);
  await pool.query("update leadforge.workspaces set demo_date='2026-12-01' where id=$1",[w]);
  if(withRep) {
    const invite=await api(w,'post','/invitations').send({email:'noah.demo@example.test',role:'representative'}).expect(201);
    await app.post(root+'/invitations/accept').set('Authorization',rep.bearer).send({token:invite.body.token}).expect(200);
  }
  return w;
}
async function lead(w:string,source='Referral',person=owner) {
  const {body}=await api(w,'post','/leads',person).send({name:'Fixture lead',company:'Synthetic report',
    email:randomUUID()+'@example.test',source,brief:'We need website redesign. The budget is USD 2,000.'}).expect(201);
  await pool.query("update leadforge.leads set created_on='2026-11-02',status='Qualified' where workspace_id=$1 and id=$2",[w,body.id]);
  return body.id as string;
}
async function deal(w:string,l:string,amount:number,currency:string,person=owner) {
  const item=await api(w,'post','/leads/'+l+'/convert',person).set('Idempotency-Key',randomUUID())
    .send({title:'Forecast fixture '+currency,amount,currency,expectedClose:'2026-12-15'}).expect(201);
  await pool.query("update leadforge.deals set created_on='2026-11-03',stage_entered='2026-11-03' where workspace_id=$1 and id=$2",[w,item.body.id]);
  await pool.query("update leadforge.deal_history set moved_on='2026-11-03' where workspace_id=$1 and deal_id=$2",[w,item.body.id]);
  return item.body.id as string;
}
async function stage(w:string,d:string,stage:string,date:string,version:number,person=owner) {
  await pool.query('update leadforge.workspaces set demo_date=$2 where id=$1',[w,date]);
  await api(w,'patch','/deals/'+d+'/stage',person).send({stage,version,reason:'Synthetic lifecycle'}).expect(200);
}
const period='?from=2026-11-01&to=2026-11-30';

it('honors a stored AI retry window and deduplicates manual retries',async()=>{
  const w=await workspace(),leadId=await lead(w);
  const prior=randomUUID();
  await pool.query("insert into leadforge.jobs(workspace_id,id,lead_id,actor_id,kind,state,attempts,retry_at,error) values($1,$2,$3,$4,'qualify','failed',3,now()+interval '1 minute','Provider unavailable')",
    [w,prior,leadId,owner.id]);
  const retryPath='/jobs/'+prior+'/retry';
  const status=(await api(w,'get','/jobs/'+prior).expect(200)).body;
  expect(status).toMatchObject({state:'failed',attempts:3,retry_at:expect.any(String)});
  const wait=await api(w,'post',retryPath).send({}).expect(503);
  expect(Number(wait.headers['retry-after'])).toBeGreaterThan(0);
  await api(w,'post',retryPath,outsider).send({}).expect(404);
  await pool.query('update leadforge.jobs set retry_at=now() where workspace_id=$1 and id=$2',[w,prior]);
  const calls=await Promise.all([api(w,'post',retryPath).send({}).expect(202),api(w,'post',retryPath).send({}).expect(202)]);
  expect(calls[0].body.id).toBe(calls[1].body.id);
  const original=(await pool.query('select confirmed from leadforge.leads where workspace_id=$1 and id=$2',[w,leadId])).rows;
  await expect.poll(async()=>(await api(w,'get','/jobs/'+calls[0].body.id).expect(200)).body.state,{timeout:10000}).toBe('complete');
  expect((await pool.query('select confirmed from leadforge.leads where workspace_id=$1 and id=$2',[w,leadId])).rows).toEqual(original);
});

it('aggregates fixed cohorts, net closures, aging and current forecasts without mixing currencies or workspaces',async()=>{
  const w=await workspace(true),separate=await workspace(false,outsider);
  const a=await lead(w,'=FIXTURE()'),b=await lead(w),c=await lead(w,undefined,rep);
  await lead(w);
  await lead(separate,'Other workspace only',outsider);
  const reopened=await deal(w,a,1000,'USD'),won=await deal(w,b,2000,'EUR'),lost=await deal(w,c,750,'USD',rep);
  await stage(w,reopened,'Won','2026-11-16',1);
  await stage(w,lost,'Lost','2026-11-17',1,rep);
  await stage(w,won,'Won','2026-11-21',1);
  await stage(w,reopened,'Proposal','2026-11-22',2);
  await pool.query("update leadforge.workspaces set demo_date='2026-12-01' where id=$1",[w]);
  const task=await api(w,'post','/tasks').send({leadId:a,title:'Fixture overdue',priority:'Medium',due:'2026-11-27'}).expect(201);
  await pool.query("update leadforge.tasks set created_on='2026-11-03' where workspace_id=$1 and id=$2",[w,task.body.id]);
  await pool.query(`insert into leadforge.tasks(workspace_id,lead_id,owner_id,title,priority,due,created_on,completed_on)
    values($1,$2,$3,'Fixture completed','Low','2026-11-29','2026-11-05','2026-11-28')`,[w,b,owner.id]);
  const report=(await api(w,'get','/reports/analytics'+period).expect(200)).body;
  expect(report).toMatchObject({leads:4,converted:3,due:2,completed:1,unscheduled:0,riskCount:1,
    stages:expect.arrayContaining([{currency:'USD',stage:'Proposal',count:1,value:1000,averageDays:8}]),
    totals:[{currency:'EUR',won:1,wonValue:2000,open:0,lostValue:0},{currency:'USD',won:0,lost:1,lostValue:750,openValue:1000,averageValue:875}],
    forecast:[{currency:'USD',month:'2026-12',count:1,amount:1000,weighted:550}]});
  expect(report.risks[0]).toMatchObject({id:reopened,overdue:true});
  expect(report.people).toContainEqual(expect.objectContaining({id:rep.id,leads:1,converted:1}));
  const historical=(await api(w,'get','/reports/analytics?from=2026-11-01&to=2026-11-21&currency=USD').expect(200)).body;
  expect(historical.totals).toMatchObject([{won:1,wonValue:1000,lost:1,openValue:0}]);
  const source=(await api(w,'get','/reports/analytics'+period+'&'+new URLSearchParams({source:'=FIXTURE()',stage:'Proposal',owner:owner.id,currency:'USD'})).expect(200)).body;
  expect(source).toMatchObject({leads:1,converted:1,riskCount:1});
  const assigned=(await api(w,'get','/reports/analytics'+period,rep).expect(200)).body;
  expect(assigned).toMatchObject({leads:1,converted:1,people:[],totals:[{currency:'USD',won:0,lost:1}]});
  await api(w,'get','/reports/analytics'+period,outsider).expect(404);
  await api(w,'get','/reports/export'+period,outsider).expect(404);
  await api(w,'get','/reports/export'+period,rep).expect(403);
  await api(w,'get','/reports/analytics'+period+'&owner='+owner.id,rep).expect(422);
  const csv=await api(w,'get','/reports/export'+period).expect(200).expect('Content-Type',/text\/csv/);
  for(const endpoint of ['/reports/analytics','/reports/export']) {
    const unknown=await api(w,'get',`${endpoint}${period}&path=caller&__lf_path=caller`).expect(422);
    expect(unknown.body.error).toMatchObject({code:'INVALID_INPUT',message:expect.stringMatching(/Unrecognized keys/)});
    await api(w,'get',`${endpoint}${period}&currency=USD&currency=EUR`).expect(422);
  }
  expect(csv.text).toContain('"\'=FIXTURE()"');
  expect(csv.text).not.toContain('Other workspace only');
  expect((await pool.query("select id from leadforge.audit where workspace_id=$1 and action='Analytics CSV exported'",[w])).rowCount).toBe(1);
  expect((await api(w,'get','/reports/analytics'+period+'&source=Missing').expect(200)).body).toMatchObject({leads:0,totals:[],forecast:[]});
});

it('changes stage defaults and audits authorized probability overrides without replacing them during default changes',async()=>{
  const w=await workspace(true);
  const d=await deal(w,await lead(w,'Referral',rep),2000,'USD',rep);
  const endpoint='/deals/'+d;
  await api(w,'patch','/forecast/defaults',rep).send({Qualified:.4,Proposal:.6,Negotiation:.8}).expect(403);
  await api(w,'patch','/forecast/defaults').send({Qualified:.4,Proposal:.6,Negotiation:.8}).expect(200);
  expect((await api(w,'get',endpoint).expect(200)).body).toMatchObject({probability:.4,version:2});
  await api(w,'patch',endpoint,rep).send({probability:.72,version:2,probabilityReason:'Customer approved scope'}).expect(403);
  await api(w,'patch',endpoint).send({probability:.72,version:2}).expect(422);
  await api(w,'patch',endpoint).send({probability:.72,version:2,probabilityReason:'Customer approved scope'}).expect(200);
  await api(w,'patch','/forecast/defaults').send({Qualified:.35,Proposal:.6,Negotiation:.8}).expect(200);
  expect((await api(w,'get',endpoint).expect(200)).body).toMatchObject({probability:.72,probability_overridden:true,version:3});
  await api(w,'patch',endpoint).send({probability:null,version:3,probabilityReason:'Return to stage default'}).expect(200);
  expect((await api(w,'get',endpoint).expect(200)).body).toMatchObject({probability:.35,probability_overridden:false,
    probabilityHistory:[{previous:.72,probability:.35,reason:'Return to stage default'},{previous:.4,probability:.72}]});
  expect((await api(w,'get',endpoint,rep).expect(200)).body.probabilityHistory).toEqual([]);
  expect((await pool.query("select distinct (details->>'probability')::float8 probability from leadforge.audit where workspace_id=$1 and action='Deal probability changed' order by 1",[w])).rows)
    .toEqual([{probability:.35},{probability:.72}]);
});

it('enforces a rolling workspace quota across concurrent users and exposes scoped usage and health',async()=>{
  const w=await workspace(true);
  await app.get('/health/live').expect(200,{status:'ok'});
  await app.get('/health/ready').expect(200,{status:'ok'});
  await api(w,'patch','/usage/limit').send({limit:1}).expect(200);
  const outcomes=await Promise.all([owner,rep].map(person=>api(w,'post','/ai/chat',person).send({question:'Show pipeline by stage'})));
  expect(outcomes.map(item=>item.status).sort()).toEqual([200,429]);
  expect(outcomes.find(item=>item.status===429)?.body.error.code).toBe('AI_QUOTA');
  const usage=(await api(w,'get','/usage').expect(200)).body;
  expect(usage).toMatchObject({limit:1,used:1,recent:[{kind:'assistant',mode:'sample',status:'complete',usage_source:'sample',input_tokens:null}]});
  await api(w,'get','/usage',rep).expect(403);
  await api(w,'get','/usage',outsider).expect(404);
  await api(w,'patch','/usage/limit',rep).send({limit:10000}).expect(403);
  const isolated=await transaction(db=>db.query('select id from ai_requests where workspace_id=$1',[w]),outsider.id);
  expect(isolated.rowCount).toBe(0);
  expect((await api(w,'get','/operations').expect(200)).body).toContainEqual({queue:'AI jobs',pending:0,failed:0,oldestSeconds:0});
});

it('recovers a stale dispatched job missing from Redis and commits one result',async()=>{
  const w=await workspace();
  const l=await lead(w),id=randomUUID();
  await transaction(async db=>{
    await db.query(`insert into jobs(workspace_id,id,actor_id,lead_id,kind,state,updated_at)
      values($1,$2,$3,$4,'qualify','running',now()-interval '3 minutes')`,[w,id,owner.id,l]);
    await db.query("insert into outbox(workspace_id,job_id,dispatched_at) values($1,$2,now()-interval '3 minutes')",[w,id]);
  });
  await expect.poll(async()=>(await api(w,'get','/jobs/'+id).expect(200)).body.state,{timeout:11000,interval:250}).toBe('complete');
  expect((await pool.query('select id from leadforge.qualifications where workspace_id=$1 and id=$2',[w,id])).rowCount).toBe(1);
  expect((await api(w,'get','/usage').expect(200)).body.recent).toContainEqual(expect.objectContaining({kind:'qualify',status:'complete'}));
});

it('records mocked provider tokens, model, estimated cost and failed requests separately',async()=>{
  const w=await workspace();
  const fetchBackup=globalThis.fetch;
  const provider='https://metrics-fixture.invalid/v1/completions';
  let response:()=>Response=()=>Response.json({usage:{prompt_tokens:300,completion_tokens:100},choices:[{message:{content:'{}'}}]});
  vi.stubGlobal('fetch',(url:URL|string|Request,options?:RequestInit)=>String(url)===provider?
    Promise.resolve(response()):fetchBackup(url,options));
  vi.stubEnv('AI_PROVIDER','live');
  vi.stubEnv('AI_MODEL','isolated-fixture-model');
  vi.stubEnv('AI_API_URL',provider);
  vi.stubEnv('AI_API_KEY','fixture-only');
  vi.stubEnv('AI_INPUT_USD_PER_MILLION','1');
  vi.stubEnv('AI_OUTPUT_USD_PER_MILLION','2');
  const generate=()=>trackAi({w,actor:owner.id},'draft',()=>providerCompletion({messages:[]}));
  try {
    await generate();
    response=()=>Response.json({choices:[{message:{content:'{}'}}]});
    await generate();
    response=()=>new Response(null,{status:503});
    await expect(generate()).rejects.toMatchObject({code:'PROVIDER_UNAVAILABLE',upstreamStatus:503});
  } finally {vi.unstubAllGlobals();vi.unstubAllEnvs();}
  const info=(await api(w,'get','/usage').expect(200)).body;
  expect(info.recent).toEqual(expect.arrayContaining([
    expect.objectContaining({mode:'live',model:'isolated-fixture-model',status:'complete',usage_source:'actual',
      input_tokens:300,output_tokens:100,estimated_cost_usd:.0005}),
    expect.objectContaining({status:'complete',usage_source:'estimated',latency_ms:expect.any(Number)}),
    expect.objectContaining({status:'failed',usage_source:'unavailable',input_tokens:null}),
  ]));
});
