import { spawn,spawnSync,type ChildProcess } from 'node:child_process';
import { randomBytes,randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync,readFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname,join,resolve } from 'node:path';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { renderFreeRuntime } from './render-free-runtime';
import { chromium,expect } from '@playwright/test';
import { localToken } from '../apps/api/src/auth';
import { connectDatabase } from '../apps/api/src/db';
import { provisionReviewer,setupDemoDatabase } from '../scripts/hosted-demo';
import type { AssistantTurn,AutomationRun,Draft,ImportPreview,Job,KnowledgeAnswer,KnowledgeDocument,Lead,Report,Task,Workspace } from '@leadforge/shared';

const renderFree=process.argv.includes('--render-free');
const existingStack=process.argv.includes('--existing-local-stack');
const project=(existingStack&&process.env.LEADFORGE_HOSTED_TEST_PROJECT)||'leadforge-hosted-check-'+randomBytes(4).toString('hex');
if(renderFree&&!/^leadforge-(hosted-check|render-free)-[a-z0-9-]+$/.test(project)) {
  throw new Error('Render restart tests require a named disposable Docker project.');
}
const compose=['compose','-p',project,'-f','compose.yaml','-f','deploy/render/compose.check.yaml'];
const dbHost='127.0.0.1:56432/leadforge';
const auth='http://127.0.0.1:56431';
const web='http://127.0.0.1:5080';
const portfolioWeb='http://127.0.0.1:5082';
const portfolioApi='http://127.0.0.1:5081';
const anon=localToken('anon');
const adminKey=localToken('service_role');
const base=web+'/api/v1';
const children:ChildProcess[]=[];
let portfolioDist:string|undefined;
let runtime:ReturnType<typeof renderFreeRuntime>|undefined;
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const sandbox=connectDatabase('postgresql://postgres:leadforge_local@'+dbHost);
const gateway=createServer(async(req,res)=>{
  // Mirror the hosted gateway's /auth/v1 prefix and CORS over local GoTrue.
  res.setHeader('Access-Control-Allow-Origin',req.headers.origin===portfolioWeb?portfolioWeb:web);
  res.setHeader('Access-Control-Allow-Headers','authorization,apikey,x-client-info,x-supabase-api-version,content-type');
  res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,OPTIONS');
  if(req.method==='OPTIONS'){res.writeHead(204).end();return;}
  if(!req.url?.startsWith('/auth/v1/')){res.writeHead(404).end();return;}
  try{
    const body:Buffer[]=[];
    for await(const chunk of req)body.push(chunk);
    const headers=new Headers();
    for(const name of ['authorization','content-type','x-supabase-api-version']) {
      if(typeof req.headers[name]==='string')headers.set(name,req.headers[name]);
    }
    const upstream=await fetch(auth+req.url.slice('/auth/v1'.length),{
      method:req.method,headers,body:body.length?Buffer.concat(body):undefined,signal:AbortSignal.timeout(8000),
    });
    res.writeHead(upstream.status,{'Content-Type':upstream.headers.get('content-type')||'application/json'});
    res.end(Buffer.from(await upstream.arrayBuffer()));
  }catch{res.writeHead(502).end();}
});

function docker(...args:string[]) {
  const command=spawnSync('docker',[...compose,...args],{stdio:'inherit',timeout:120_000});
  if(command.status!==0)throw new Error('Hosted test Docker command failed.');
}
function start(file:string,env:Record<string,string>,args:string[]=[]){
  const child=spawn(process.execPath,['--import','tsx',file,...args],{stdio:'inherit',env:{
    ...process.env,HOSTED_DEMO:'true',LOCAL_DEMO:'false',NODE_ENV:'production',AI_PROVIDER:'sample',
    REDIS_URL:'redis://127.0.0.1:56380',DATABASE_CA_BASE64:'',EMBEDDING_PROVIDER:'sample',
    SUPABASE_STORAGE_URL:'http://127.0.0.1:56434',SUPABASE_STORAGE_SERVICE_KEY:adminKey,...env,
  }});
  children.push(child);
  return child;
}
async function until<T>(run:()=>Promise<T|null>,message:string,timeoutMs=renderFree?45_000:17_500) {
  const end=Date.now()+timeoutMs;
  while(Date.now()<end){
    const result=await run();
    if(result!==null)return result;
    await sleep(250);
  }
  throw new Error(message);
}
const post=(body:object)=>({method:'POST',body:JSON.stringify(body)});
async function call<T>(suffix:string,token:string,expected=200,init:RequestInit={},key?:string) {
  const response=await fetch(base+suffix,{...init,headers:{
    'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(key?{'Idempotency-Key':key}:{}),
  }});
  const content=await response.json();
  assert.equal(response.status,expected,`${init.method||'GET'} ${suffix}: ${JSON.stringify(content)}`);
  return content as T;
}
const initial={openValue:114500,wonRevenue:36500,conversion:42,overdue:3};
const checkTotals=(report:Report)=>{for(const [key,value] of Object.entries(initial))assert.equal(report[key as keyof typeof initial],value);};
let ownsDocker=false;
try {
  if(!existingStack) {
    ownsDocker=true;
    docker('up','-d','--wait','--wait-timeout','45');
  } else {
    const {rows:[db]}=await sandbox.query("select current_database() name,to_regclass('leadforge.workspaces') existing");
    if(db.name!=='leadforge'||db.existing) throw new Error('The supplied test stack must be disposable and unmigrated.');
  }
  const apiPassword=randomBytes(32).toString('hex');
  const workerPassword=randomBytes(32).toString('hex');
  const provisionerPassword=randomBytes(32).toString('hex');
  await setupDemoDatabase(sandbox,apiPassword,workerPassword,provisionerPassword);
  const reviewers=await Promise.all(['A','B','Unassigned'].map(async label=>{
    const email='reviewer-'+label.toLowerCase()+'@example.test';
    const password=randomBytes(24).toString('hex');
    const created=await fetch(auth+'/admin/users',{...post({email,password,email_confirm:true}),headers:{
      Authorization:'Bearer '+adminKey,'Content-Type':'application/json',
    }});
    assert.equal(created.status,200,'Hosted reviewer account creation');
    const user=await created.json() as {id:string};
    const seeded=label==='Unassigned'?null:await provisionReviewer(sandbox,email,'Reviewer '+label);
    const login=await fetch(auth+'/token?grant_type=password',{...post({email,password}),headers:{'Content-Type':'application/json'}});
    assert.equal(login.status,200,'Hosted reviewer sign-in');
    const {access_token:token}=await login.json() as {access_token:string};
    return {email,password,token,workspace:seeded?.workspace||'',id:user.id};
  }));
  const [a,b,unassigned]=reviewers;
  const signup=await fetch(auth+'/signup',{...post({email:'uninvited@example.test',password:randomBytes(24).toString('hex')}),
    headers:{'Content-Type':'application/json'}});
  assert.equal((await signup.json()).error_code,'signup_disabled');

  gateway.listen(0,'127.0.0.1');
  await once(gateway,'listening');
  const address=gateway.address();
  assert(address&&typeof address!=='string');
  const apiDatabase='postgresql://lf_demo_api:'+apiPassword+'@'+dbHost;
  const rls=connectDatabase(apiDatabase);
  try {
    await assert.rejects(rls.query('select id from auth.users'),{code:'42501'});
    const db=await rls.connect();
    try {
      await db.query('begin');
      await db.query('set local role authenticated');
      await db.query("select set_config('request.jwt.claim.sub',$1,true)",[b.id]);
      const result=await db.query('select distinct workspace_id from leadforge.leads');
      assert.deepEqual(result.rows,[{workspace_id:b.workspace}]);
    } finally {
      await db.query('rollback');
      db.release();
    }
  } finally { await rls.end(); }
  start('apps/api/src/server.ts',{PORT:'5080',SERVE_WEB:'true',DATABASE_URL:apiDatabase,
    SUPABASE_URL:'http://127.0.0.1:'+address.port,SUPABASE_PUBLISHABLE_KEY:anon});
  const reviewerWorker=start('apps/worker/src/worker.ts',{DATABASE_URL:'postgresql://lf_demo_worker:'+workerPassword+'@'+dbHost});
  await until(async()=>{
    const response=await fetch(base+'/health').catch(()=>null);
    return response?.ok?true:null;
  },'Hosted-mode Express API never became healthy.');

  const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined});
  try {
    const page=await browser.newPage({viewport:{width:1440,height:900}});
    await page.goto(web);
    await expect(page.getByText(/Invite-only demo/)).toBeVisible();
    await expect(page.getByRole('button',{name:'Create an account'})).toHaveCount(0);
    await expect(page.getByRole('button',{name:'Explore interactive demo'})).toHaveCount(0);
    await page.getByLabel('Email',{exact:true}).fill(a.email);
    await page.getByLabel('Password',{exact:true}).fill(a.password);
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    await expect(page.getByText('Try the demo workflow')).toBeVisible();
    await expect(page.getByText(/Synthetic records.*AI sample output.*Simulated email/)).toBeVisible();
    const metrics=page.getByRole('region',{name:'Sales metrics'});
    for(const value of ['$114,500','$36,500','42%','3'])await expect(metrics.getByText(value,{exact:true})).toBeVisible();
  }finally{await browser.close();}

  const path=(workspace:string,suffix:string)=>'/workspaces/'+workspace+suffix;
  for(const reviewer of [a,b]){
    const list=await call<Workspace[]>('/workspaces',reviewer.token);
    assert.deepEqual(list.map(item=>item.id),[reviewer.workspace]);
    checkTotals(await call<Report>(path(reviewer.workspace,'/reports/summary'),reviewer.token));
  }
  assert.deepEqual(await call<Workspace[]>('/workspaces',unassigned.token),[]);
  await call(path(a.workspace,'/leads'),'',401);
  await call('/workspaces',a.token,403,post({name:'Unauthorized extra workspace'}));
  await call('/invitations/accept',a.token,403,post({token:'unissued'}));
  await call(path(a.workspace,'/invitations'),a.token,403,post({email:'uninvited@example.test',role:'manager'}));
  await call(path(a.workspace,'/leads'),b.token,404);
  await call(path(a.workspace,'/reports/summary'),unassigned.token,404);

  const csv=readFileSync('docs/leadforge/fixtures/lead-import.csv','utf8');
  const preview=(who:typeof a)=>call<ImportPreview>(path(who.workspace,'/leads/import'),who.token,200,post({mode:'preview',csv}));
  for(const who of [a,b]){
    const result=await preview(who);
    assert.deepEqual([result.ready,result.duplicate,result.invalid],[1,1,1]);
  }
  const route=(suffix:string)=>path(a.workspace,suffix);
  const assistant=await call<AssistantTurn>(route('/ai/chat'),a.token,200,post({question:'Show pipeline by stage'}));
  assert.equal(assistant.pipeline[0]?.openAmount,'114500.00');
  assert.equal(assistant.pipeline[0]?.wonAmount,'36500.00');
  const transcript=await call<AssistantTurn[]>(route('/assistant/turns'),a.token);
  assert.ok(transcript.some(turn=>turn.id===assistant.id));
  await call(route('/assistant/turns'),b.token,404);
  const uploaded=await call<{id:string}>(route('/documents'),a.token,202,post({name:'Rehearsal.md',body:'The violet sandstone checklist requires written acceptance.'}));
  await until(async()=>{
    const documents=await call<KnowledgeDocument[]>(route('/documents'),a.token);
    return documents.some(doc=>doc.id===uploaded.id&&doc.state==='Indexed')?true:null;
  },'The restricted worker did not index the knowledge document.');
  const question=post({question:'What does the violet sandstone checklist require?' });
  const cited=await call<KnowledgeAnswer>(route('/ai/chat'),a.token,200,question);
  assert.equal(cited.citations[0]?.documentId,uploaded.id);
  const separate=await call<KnowledgeAnswer>(path(b.workspace,'/ai/chat'),b.token,200,question);
  assert.deepEqual(separate.citations,[]);
  await call(route('/documents/'+uploaded.id),a.token,202,{method:'DELETE'});
  await until(async()=>{
    const documents=await call<KnowledgeDocument[]>(route('/documents'),a.token);
    return documents.some(doc=>doc.id===uploaded.id)?null:true;
  },'The restricted worker did not remove the knowledge document.');
  const imported=await call<{created:string[]}>(route('/leads/import'),a.token,200,post({mode:'commit',csv}),'hosted-check-import');
  assert.equal(imported.created.length,1);
  const leadId=imported.created[0];
  await call(path(b.workspace,'/leads/'+leadId),b.token,404);
  async function runJob(suffix:string){
    const job=await call<Job>(route('/ai/'+suffix),a.token,202,post({leadId}),randomBytes(8).toString('hex'));
    return until(async()=>{
      const latest=await call<Job>(route('/jobs/'+job.id),a.token);
      assert.notEqual(latest.state,'failed',latest.error||'Hosted worker failed');
      return latest.state==='complete'&&latest.result ? latest.result.id : null;
    },'Hosted worker did not finish '+suffix);
  }
  const qualificationId=await runJob('qualify');
  const lead=await call<Lead>(route('/leads/'+leadId),a.token);
  assert.equal(lead.score,77);
  await call(route('/leads/'+leadId+'/review'),a.token,200,post({
    qualificationId,decisions:{service:'accept',budget:'accept',currency:'accept',timeline:'accept'},status:'Qualified',
  }));
  await call(route('/leads/'+leadId),a.token,200,{method:'PATCH',body:JSON.stringify({permission:'Permitted'})});
  const draftId=await runJob('drafts');
  const draft=await call<Draft>(route('/drafts/'+draftId),a.token);
  assert.equal(draft.provider,'AI sample output');
  const review={recipient:draft.recipient,subject:draft.subject,version:draft.version};
  const approval=route('/actions/'+draftId+'/approve');
  await call(approval,b.token,404,post(review));
  await call(approval,a.token,200,post(review));
  const delivery=await call<{status:string}>(route('/actions/'+draftId+'/deliver'),a.token,200,post({...review,confirmed:true}));
  assert.equal(delivery.status,'Simulated');
  const deal=await call<{id:string}>(route('/leads/'+leadId+'/convert'),a.token,201,post({
    title:'Meridian redesign',amount:6000,currency:'USD',
  }),'hosted-check-convert');
  await call(route('/deals/'+deal.id+'/stage'),b.token,404,{method:'PATCH',body:JSON.stringify({stage:'Won',version:1,reason:'Denied'})});
  await call(route('/deals/'+deal.id+'/stage'),a.token,200,{method:'PATCH',body:JSON.stringify({stage:'Proposal',version:1})});
  await call(route('/deals/'+deal.id+'/stage'),a.token,200,{method:'PATCH',body:JSON.stringify({stage:'Won',version:2,reason:'Synthetic signed proposal'})});
  const task=await call<{id:string}>(route('/tasks'),a.token,201,post({title:'Confirm delivery kickoff',due:'2026-11-23',priority:'Medium',dealId:deal.id}));
  assert.equal((await call<Report>(route('/reports/summary'),a.token)).overdue,4);
  await call(route('/tasks/'+task.id),b.token,404,{method:'PATCH',body:JSON.stringify({completed:true})});
  await call(route('/tasks/'+task.id),a.token,200,{method:'PATCH',body:JSON.stringify({completed:true})});
  const tasks=await call<Task[]>(route('/tasks'),a.token);
  assert.equal(tasks.find(item=>item.id===task.id)?.completed_on,'2026-11-24');
  const changed=await call<Report>(route('/reports/summary'),a.token);
  assert.equal(changed.wonRevenue,42500);
  assert.equal(changed.overdue,3);
  assert.equal((await preview(b)).ready,1);
  checkTotals(await call<Report>(path(b.workspace,'/reports/summary'),b.token));
  assert.equal((await provisionReviewer(sandbox,a.email,'Reviewer A')).created,false);
  assert.equal((await call<Report>(route('/reports/summary'),a.token)).wonRevenue,42500);
  await call(route('/rules'),a.token,200,post({name:'Hosted workflow rehearsal',trigger:'Conversation analysis completed',enabled:true,
    conditions:[{field:'proposalRequested',op:'eq',value:true}],actions:[
      {type:'notify',title:'Proposal requested'},{type:'create_follow_up',title:'Review proposal request',priority:'High',dueDays:1},
      {type:'generate_draft',purpose:'Proposal',tone:'Professional'},
      {type:'recommend_update',field:'timeline',value:'Nine weeks'},
    ]}));
  const reply=await call<{id:string}>(route('/activities'),a.token,201,post({
    leadId,title:'Rehearsal customer reply',body:'Could you send me a proposal?',direction:'Incoming',occurredAt:'2026-11-24T12:00:00Z',
  }));
  await call(route('/activities/'+reply.id+'/reply-analysis'),a.token,202,post({}),'hosted-reply-analysis');
  const workflow=await until(async()=>{
    const feed=await call<{history:AutomationRun[]}>(route('/rules'),a.token);
    const run=feed.history.find(item=>item.source.activityId===reply.id);
    assert.notEqual(run?.state,'Failed',run?.error??'Restricted automation worker failed.');
    return run?.state==='Complete'?run:null;
  },'The restricted automation worker did not finish the workflow.');
  assert.equal(workflow.actions.length,4);
  const workflowDraft=await until(async()=>{
    const job=await call<Job>(route('/jobs/'+workflow.actions[2].result!.id),a.token);
    return job.state==='complete'?job.result?.id??null:null;
  },'The automated draft job did not finish.');
  assert.equal((await call<Draft>(route('/drafts/'+workflowDraft),a.token)).approved_at,null);
  const recommendation=await call<AssistantTurn>(route('/assistant/turns/'+workflow.actions[3].result!.id),a.token);
  assert.equal(recommendation.action?.state,'pending');
  await call(route('/rules'),b.token,404);
  console.log('Hosted-mode sign-in, fixture totals, sales workflow and reviewer isolation passed.');
  if(renderFree&&reviewerWorker.exitCode===null&&reviewerWorker.signalCode===null){
    const exited=once(reviewerWorker,'exit');
    reviewerWorker.kill();
    await exited;
  }

  const provisionerDatabase='postgresql://lf_demo_provisioner:'+provisionerPassword+'@'+dbHost;
  const provisioner=connectDatabase(provisionerDatabase);
  try{
    assert.equal((await provisioner.query('select id from leadforge.workspaces')).rowCount,0);
    await assert.rejects(provisioner.query('select * from auth.users'),{code:'42501'});
  }finally{await provisioner.end();}
  const portfolioEnv={
    PUBLIC_DEMO:'true',APP_ORIGIN:portfolioWeb,
    SUPABASE_URL:'http://127.0.0.1:'+address.port,SUPABASE_PUBLISHABLE_KEY:anon,SUPABASE_DEMO_AUTH_KEY:adminKey,
    DEMO_PROVISIONER_DATABASE_URL:provisionerDatabase,DEMO_RATE_SECRET:randomBytes(32).toString('hex'),DEMO_PER_IP_HOUR:'2',
    GOOGLE_CLIENT_ID:'must-not-activate',GOOGLE_CLIENT_SECRET:'must-not-activate',GOOGLE_TOKEN_KEY_BASE64:randomBytes(32).toString('base64'),
  };
  const workerDatabase='postgresql://lf_demo_worker:'+workerPassword+'@'+dbHost;
  if(renderFree){
    runtime=renderFreeRuntime(project,{...portfolioEnv,PORT:'5081',SERVE_WEB:'false',HOSTED_DEMO:'true',LOCAL_DEMO:'false',
      NODE_ENV:'production',AI_PROVIDER:'sample',EMBEDDING_PROVIDER:'sample',SUPABASE_STORAGE_URL:'http://127.0.0.1:56434',
      SUPABASE_STORAGE_SERVICE_KEY:adminKey,LEADFORGE_API_DATABASE_URL:apiDatabase,LEADFORGE_WORKER_DATABASE_URL:workerDatabase});
    runtime.start();
  }else{
    start('apps/api/src/server.ts',{...portfolioEnv,PORT:'5081',SERVE_WEB:'false',DATABASE_URL:apiDatabase});
    start('apps/worker/src/worker.ts',{...portfolioEnv,DATABASE_URL:workerDatabase});
  }
  portfolioDist=mkdtempSync(join(tmpdir(),'leadforge-portfolio-'));
  const viteArgs=['--config','apps/web/vite.config.ts','--outDir',portfolioDist];
  const frontendBuild=spawnSync(process.execPath,['node_modules/vite/bin/vite.js','build',...viteArgs],{
    env:{...process.env,VITE_API_ORIGIN:portfolioApi},stdio:'inherit',timeout:90000,
  });
  assert.equal(frontendBuild.status,0,'Portfolio production build failed');
  start('node_modules/vite/bin/vite.js',{PORT:'5081',VITE_API_ORIGIN:portfolioApi},
    ['preview',...viteArgs,'--port','5082','--strictPort','--host','127.0.0.1']);
  const pb=portfolioApi+'/api/v1';
  const c=(suffix:string,token='',method='GET',body?:unknown,key?:string)=>fetch(pb+suffix,{method,
    body:body===undefined?undefined:JSON.stringify(body),headers:{Origin:portfolioWeb,
      ...(body===undefined?{}:{'Content-Type':'application/json'}),...(token?{Authorization:'Bearer '+token}:{}),
      ...(key?{'Idempotency-Key':key}:{})}});
  const ready=()=>until(async()=>((await fetch(pb+'/health',{signal:AbortSignal.timeout(3000)}).catch(()=>null))?.ok?true:null),'Portfolio API did not become healthy.');
  await ready();
  runtime?.memory('ready');
  await until(async()=>((await fetch(portfolioWeb).catch(()=>null))?.ok?true:null),'Portfolio Vite frontend did not start.');
  const blocked=await fetch(pb+'/demo/sessions',{...post({}),headers:{Origin:'https://different.example','Content-Type':'application/json'}});
  assert.equal(blocked.status,403);
  assert.equal(blocked.headers.get('Access-Control-Allow-Origin'),null);
  assert.equal((await c('/workspaces')).status,401);
  assert.deepEqual(await (await c('/workspaces',a.token)).json(),[]);
  const preflight=await fetch(pb+'/demo/sessions',{method:'OPTIONS',headers:{Origin:portfolioWeb,'Access-Control-Request-Method':'POST'}});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),portfolioWeb);

  const portfolioBrowser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE||undefined});
  try{
    const visit=async(width:number)=>{
      const session=await portfolioBrowser.newContext({viewport:{width,height:880}});
      const page=await session.newPage();
      if(renderFree&&width>600) await page.route(pb+'/config',route=>route.fulfill({status:503,body:'Service starting'}),{times:1});
      await page.goto(portfolioWeb+'/pipeline');
      if(renderFree&&width>600) await expect(page.getByText(/A cold start can take/)).toBeVisible();
      await expect(page.getByText(/Developed by Umar Abdullah/)).toBeVisible({timeout:15_000});
      await expect(page.getByText(/\bCodeve\b/i)).toHaveCount(0);
      await expect(page.getByRole('button',{name:'Explore interactive demo'})).toHaveCount(1);
      await expect(page.getByLabel('Password',{exact:true})).toHaveCount(0);
      const responsePromise=page.waitForResponse(response=>response.url()===pb+'/demo/sessions'&&response.request().method()==='POST');
      const button=page.getByRole('button',{name:'Explore interactive demo'});
      if(width>600) {
        await page.keyboard.press('Tab');
        await expect(button).toBeFocused();
        await page.keyboard.press('Enter');
      } else await button.click();
      const response=await responsePromise;
      assert.equal(response.status(),201);
      assert.equal(response.headers()['cache-control'],'no-store');
      const sessionPayload=await response.json() as {access_token:string;refresh_token:string;expiresAt:string;password?:string};
      assert.equal(sessionPayload.password,undefined);
      const list=await (await c('/workspaces',sessionPayload.access_token)).json() as Workspace[];
      assert.equal(list.length,1);
      const [workspace]=list;
      assert.equal(workspace.name,'Demo Agency');
      assert.equal(workspace.expiresAt,sessionPayload.expiresAt);
      await expect(page.getByText(/Temporary demo workspace/)).toBeVisible();
      await page.reload();
      await expect(page.getByText(/Temporary demo workspace/)).toBeVisible();
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),'Portfolio overflow at '+width);
      return {page,workspace,token:sessionPayload.access_token,refresh:sessionPayload.refresh_token};
    };
    const [firstVisit,secondVisit]=await Promise.all([visit(1440),visit(390)]);
    const w1=firstVisit.workspace.id,w2=secondVisit.workspace.id;
    assert.notEqual(w1,w2);
    for(const visitor of [firstVisit,secondVisit]) {
      checkTotals(await (await c(path(visitor.workspace.id,'/reports/summary'),visitor.token)).json());
    }
    assert.equal((await c(path(w1,'/reports/summary'),secondVisit.token)).status,404);
    assert.equal((await c(path(w1,'/documents'),secondVisit.token)).status,404);
    assert.equal((await c(path(w1,'/tasks'),secondVisit.token,'POST',{title:'Cross-tenant attempt'})).status,404);
    const rls=connectDatabase(apiDatabase);
    try {
      const db=await rls.connect();
      try{
        await db.query('begin');
        await db.query('set local role authenticated');
        await db.query("select set_config('request.jwt.claim.sub',$1,true)",[w2]);
        assert.deepEqual((await db.query('select distinct workspace_id from leadforge.leads')).rows,[{workspace_id:w2}]);
        assert.equal((await db.query('select * from leadforge.leads where workspace_id=$1',[w1])).rowCount,0);
        await assert.rejects(db.query('update leadforge.workspaces set public_demo_expires_at=now()'),{code:'42501'});
      }finally{await db.query('rollback');db.release();}
    }finally{await rls.end();}
    assert.equal((await c(path(w1,'/usage/limit'),firstVisit.token,'PATCH',{limit:10000})).status,403);
    assert.equal((await c(path(w1,'/integrations/google/connect'),firstVisit.token,'POST',{capabilities:['gmail_send']})).status,503);
    const integration=await (await c(path(w1,'/integrations/google'),firstVisit.token)).json();
    assert.deepEqual([integration.configured,integration.liveOutreach,integration.liveInvites],[false,false,false]);
    const reportsPath=path(w1,'/reports/summary');
    const task=await c(path(w1,'/tasks'),firstVisit.token,'POST',{title:'Private demo task',due:'2026-11-23',priority:'High'});
    assert.equal(task.status,201);
    assert.equal((await (await c(reportsPath,firstVisit.token)).json()).overdue,4);
    assert.equal((await (await c(path(w2,'/reports/summary'),secondVisit.token)).json()).overdue,3);
    const limit=await c('/demo/sessions','','POST',{});
    assert.equal(limit.status,429);
    assert.equal(limit.headers.get('Retry-After'),'3600');
    assert.equal((await limit.json()).error.code,'DEMO_RATE_LIMIT');
    start('apps/api/src/server.ts',{...portfolioEnv,PORT:'5084',SERVE_WEB:'false',DATABASE_URL:apiDatabase,
      DEMO_PER_IP_HOUR:'10',DEMO_MAX_WORKSPACES:'2'});
    const capacityUrl='http://127.0.0.1:5084/api/v1';
    await until(async()=>((await fetch(capacityUrl+'/health').catch(()=>null))?.ok?true:null),'Capacity test API did not start.');
    const capacity=await fetch(capacityUrl+'/demo/sessions',{...post({}),headers:{Origin:portfolioWeb,'Content-Type':'application/json'}});
    assert.equal(capacity.status,429);
    assert.equal((await capacity.json()).error.code,'DEMO_CAPACITY');

    async function visitorCall<T>(suffix:string,status=200,method='GET',body?:unknown,key?:string) {
      const response=await c(path(w1,suffix),firstVisit.token,method,body,key);
      assert.equal(response.status,status,method+' '+suffix);
      return await response.json() as T;
    }
    const newLead=await visitorCall<{created:string[]}>('/leads/import',200,'POST',{mode:'commit',csv},'portfolio-import');
    assert.equal(newLead.created.length,1);
    const [publicLead]=newLead.created;
    async function recoverPortfolioJob(app:NonNullable<typeof runtime>,kind:string,submit:()=>Promise<Job>){
      const redis=new Redis('redis://127.0.0.1:56380',{maxRetriesPerRequest:1});
      const queue=new Queue('leadforge-ai',{connection:redis});
      const queued=kind==='qualify';
      const lock=queued?undefined:await sandbox.connect();
      try{
        if(queued) await queue.pause();
        else{
          await lock!.query('begin');
          await lock!.query('lock table leadforge.drafts in share mode');
        }
        const job=await submit();
        const {id}=job;
        await until(async()=>{
          const [existing,{rows:[row]}]=await Promise.all([queue.getJob(id),sandbox.query(`select j.state,o.dispatched_at
            from leadforge.jobs j join leadforge.outbox o on (j.workspace_id,j.id)=(o.workspace_id,o.job_id)
            where j.workspace_id=$1 and j.id=$2`,[w1,id])]);
          const expectedState=queued?'queued':'running';
          if(!existing||row?.state!==expectedState||!row.dispatched_at) return null;
          return queued?(await existing.isDelayed()?null:true):(await existing.isActive()?true:null);
        },'The persisted job did not reach the targeted interruption point.');
        assert.equal((await c(path(w1,'/jobs/'+id),secondVisit.token)).status,404);
        app.memory(kind+' before restart');
        app.stop(!queued);
        if(queued) await queue.resume();
        else {
          await lock!.query('rollback');
          const jobKey=queue.toKey(id);
          await queue.close();
          redis.disconnect();
          docker('restart','redis');
          const restartedRedis=new Redis('redis://127.0.0.1:56380',{maxRetriesPerRequest:1,commandTimeout:2500});
          try{
            const exists=await until(()=>restartedRedis.exists(jobKey).catch(()=>null),
              'Disposable Key Value did not recover after a restart.');
            assert.equal(exists,0,'Free Key Value should lose the job on restart');
          }finally{restartedRedis.disconnect();}
        }
        const {rows:[persisted]}=await sandbox.query('select state,attempts from leadforge.jobs where workspace_id=$1 and id=$2',[w1,id]);
        assert.deepEqual(persisted,queued?{state:'queued',attempts:0}:{state:'running',attempts:1});
        const restartedAt=performance.now();
        app.start();
        await ready();
        return {job,restartedAt};
      }finally{
        if(lock){await lock.query('rollback');lock.release();}
        await queue.close();
        redis.disconnect();
      }
    }
    const resultId=async(kind:string,key:string)=>{
      const submit=()=>visitorCall<Job>('/ai/'+kind,202,'POST',{leadId:publicLead},key);
      const {job,restartedAt}=runtime?await recoverPortfolioJob(runtime,kind,submit):{job:await submit(),restartedAt:undefined};
      const result=await until(async()=>{
        const latest=await visitorCall<Job>('/jobs/'+job.id);
        assert.notEqual(latest.state,'failed',latest.error||'Public sample job failed');
        return latest.state==='complete'?latest.result?.id??null:null;
      },'Public demo worker did not finish '+kind,runtime?175_000:undefined);
      if(restartedAt!==undefined){
        const table=kind==='qualify'?'qualifications':'drafts';
        const {rows:[record]}=await sandbox.query(`select j.state,j.attempts,
          (select count(*)::integer from leadforge.${table} where workspace_id=j.workspace_id and id=j.id) result_count,
          (select count(*)::integer from leadforge.ai_usage where workspace_id=j.workspace_id and job_id=j.id) usage_count
          from leadforge.jobs j where j.workspace_id=$1 and j.id=$2`,[w1,job.id]);
        assert.deepEqual(record,{state:'complete',attempts:kind==='qualify'?1:2,result_count:1,usage_count:1});
        console.log('Render rehearsal recovered '+kind+' in '+Math.round(performance.now()-restartedAt)+' ms after restart with one result');
      }
      return result;
    };
    const publicQualification=await resultId('qualify','portfolio-qualification');
    assert.equal((await visitorCall<Lead>('/leads/'+publicLead)).score,77);
    await visitorCall('/leads/'+publicLead+'/review',200,'POST',{
      qualificationId:publicQualification,decisions:{service:'accept',budget:'accept',currency:'accept',timeline:'accept'},status:'Qualified',
    });
    await visitorCall('/leads/'+publicLead,200,'PATCH',{permission:'Permitted'});
    const publicDraft=await resultId('drafts','portfolio-draft');
    const publicDraftDetails=await visitorCall<Draft>('/drafts/'+publicDraft);
    const draftReview={recipient:publicDraftDetails.recipient,subject:publicDraftDetails.subject,version:publicDraftDetails.version};
    assert.equal(publicDraftDetails.provider,'AI sample output');
    await visitorCall('/actions/'+publicDraft+'/approve',200,'POST',draftReview);
    assert.equal((await visitorCall<{status:string}>('/actions/'+publicDraft+'/deliver',200,'POST',{...draftReview,confirmed:true})).status,'Simulated');
    await visitorCall('/actions/'+publicDraft+'/gmail-deliver',422,'POST',{...draftReview,confirmed:true,liveConfirmed:true},'public-live-blocked');
    const opportunity=await visitorCall<{id:string}>('/leads/'+publicLead+'/convert',201,'POST',{
      title:'Meridian redesign',amount:6000,currency:'USD',
    },'portfolio-convert');
    await visitorCall('/deals/'+opportunity.id+'/stage',200,'PATCH',{stage:'Proposal',version:1});
    await visitorCall('/deals/'+opportunity.id+'/stage',200,'PATCH',{stage:'Won',version:2,reason:'Synthetic signed proposal'});
    const followUp=await visitorCall<{id:string}>('/tasks',201,'POST',{
      title:'Confirm delivery kickoff',priority:'Medium',due:'2026-11-23',dealId:opportunity.id,
    });
    assert.equal((await visitorCall<Report>('/reports/summary')).overdue,5);
    await visitorCall('/tasks/'+followUp.id,200,'PATCH',{completed:true});
    const newTotals=await visitorCall<Report>('/reports/summary');
    assert.equal(newTotals.wonRevenue,42500);
    assert.equal(newTotals.overdue,4);
    checkTotals(await (await c(path(w2,'/reports/summary'),secondVisit.token)).json());
    const publicReply=await visitorCall<{id:string}>('/activities',201,'POST',{leadId:publicLead,
      title:'Sample opt-out',body:'Please stop contacting me.',direction:'Incoming',occurredAt:'2026-11-24T12:00:00Z'});
    assert.equal((await visitorCall<{optOutQuote:string}>('/activities/'+publicReply.id+'/reply-analysis')).optOutQuote,'Please stop contacting me.');
    const rule={name:'Confirm opt-out workflow',trigger:'Outreach opt-out',enabled:true,conditions:[],actions:[{type:'suppress_outreach'}]};
    const createdRule=await visitorCall<{id:string;version:number}>('/rules',200,'POST',rule);
    const edited=await firstVisit.page.evaluate(async({url,token,changes})=>{
      const response=await fetch(url,{method:'PUT',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
        body:JSON.stringify(changes)});
      return {status:response.status,version:(await response.json()).version};
    },{url:pb+path(w1,'/rules/'+createdRule.id),token:firstVisit.token,
      changes:{...rule,name:'Suppress outreach after a confirmed opt-out',expectedVersion:createdRule.version}});
    assert.deepEqual(edited,{status:200,version:2});
    await visitorCall('/activities/'+publicReply.id+'/opt-out',200,'POST',{confirmed:true});
    await visitorCall('/actions/'+publicDraft+'/deliver',422,'POST',{...draftReview,confirmed:true});
    await until(async()=>{
      const feed=await visitorCall<{history:AutomationRun[]}>('/rules');
      return feed.history.some(run=>run.state==='Complete'&&run.trigger==='Outreach opt-out')?true:null;
    },'Public opt-out workflow did not complete.');

    const docsPath=path(w1,'/documents');
    const sampleDocument=await until(async()=>{
      const docs=await (await c(docsPath,firstVisit.token)).json() as KnowledgeDocument[];
      return docs.find(doc=>doc.state==='Indexed'&&doc.name==='Demo Agency Service Guide.md')??null;
    },'Public demo service guide did not index.');
    const answer=await (await c(path(w1,'/ai/chat'),firstVisit.token,'POST',{question:'What does Demo Agency charge for a website redesign?'})).json() as KnowledgeAnswer;
    assert.equal(answer.citations[0]?.documentId,sampleDocument.id);
    const uploadedPublic=await c(docsPath,firstVisit.token,'POST',{name:'PrivatePricing.txt',body:'The cobalt prism package costs USD 8765.'});
    assert.equal(uploadedPublic.status,202);
    const privateFile=(await uploadedPublic.json()).id;
    await until(async()=>{
      const docs=await (await c(docsPath,firstVisit.token)).json() as KnowledgeDocument[];
      return docs.find(doc=>doc.state==='Indexed'&&doc.id===privateFile)??null;
    },'Public demo private upload did not index.');
    const privateAnswer=await (await c(path(w2,'/ai/chat'),secondVisit.token,'POST',{question:'What does the cobalt prism package cost?'})).json() as KnowledgeAnswer;
    assert.ok(!privateAnswer.citations.some(item=>item.documentId===privateFile));
    const file='http://127.0.0.1:56434/object/authenticated/leadforge-knowledge/'+w1+'/'+sampleDocument.id;
    const headers={Authorization:'Bearer '+adminKey};
    assert.equal((await fetch(file,{headers})).status,200);
    const jobId=randomUUID();
    const db=await sandbox.connect();
    try {
      await db.query('begin');
      await db.query('select pg_advisory_xact_lock(hashtextextended($1,74))',[w1]);
      await db.query("update leadforge.workspaces set public_demo_expires_at=now()-interval '1 minute' where id=$1",[w1]);
      await db.query("update leadforge.demo_visitors set expires_at=now()-interval '1 minute',cleanup_at=now()+interval '2 seconds' where id=$1",[w1]);
      await db.query(`insert into leadforge.jobs(workspace_id,id,lead_id,actor_id,kind)
        select $1,$2,id,$1,'qualify' from leadforge.leads where workspace_id=$1 limit 1`,[w1,jobId]);
      await db.query('commit');
    }finally{db.release();}
    const revoked=await c(reportsPath,firstVisit.token);
    assert.ok([401,404].includes(revoked.status));
    await until(async()=>{
      const {rows:[row]}=await sandbox.query('select cleaned_at from leadforge.demo_visitors where id=$1',[w1]);
      return row.cleaned_at;
    },'Public demo worker did not finish expiry cleanup.');
    assert.equal((await sandbox.query('select 1 from leadforge.workspaces where id=$1',[w1])).rowCount,0);
    assert.equal((await sandbox.query('select 1 from leadforge.profiles where id=$1',[w1])).rowCount,0);
    for(const table of ['jobs','outbox','ai_usage','rule_events','rule_versions','rule_runs','rule_action_runs','documents','document_chunks']) {
      assert.equal((await sandbox.query('select 1 from leadforge.'+table+' where workspace_id=$1',[w1])).rowCount,0,table+' was not cleared');
    }
    assert.equal((await sandbox.query('select 1 from auth.users where id=$1',[w1])).rowCount,0);
    assert.ok(!(await fetch(file,{headers})).ok);
    await firstVisit.page.reload();
    await expect(firstVisit.page.getByRole('button',{name:'Explore interactive demo'})).toBeVisible({timeout:35_000});
    await expect(secondVisit.page.getByText(/Temporary demo workspace/)).toBeVisible();
    assert.equal((await c(path(w2,'/leads'),secondVisit.token)).status,200);
    assert.equal((await call<Report>(route('/reports/summary'),a.token)).wonRevenue,42500);
    runtime?.memory('complete demo journey');
    if(renderFree){
      const redis=new Redis('redis://127.0.0.1:56380',{maxRetriesPerRequest:1});
      try {console.log('Render rehearsal Key Value', (await redis.info('memory')).split('\r\n').filter(line=>/^(used_memory_peak|maxmemory):/.test(line)).join(' '));}
      finally{redis.disconnect();}
    }
    console.log('Built portfolio desktop and phone entry, refresh, isolation, full CRM workflow, automation editing, opt-outs, RAG, rate limits and expiry cleanup passed.');
  }finally{await portfolioBrowser.close();}
}finally{
  try{runtime?.remove();}catch(error){console.error(error);process.exitCode=1;}
  for(const child of children)child.kill();
  gateway.close();
  await sandbox.end();
  if(portfolioDist&&dirname(resolve(portfolioDist))===resolve(tmpdir())) rmSync(portfolioDist,{recursive:true,force:true});
  if(ownsDocker)docker('down','-v');
}
