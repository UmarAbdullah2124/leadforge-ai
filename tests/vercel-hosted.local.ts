import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { parse } from 'dotenv';
import type { AutomationRun,Draft,Job,KnowledgeAnswer,KnowledgeDocument,Report,Workspace } from '@leadforge/shared';
import { pricingPdf } from './knowledge-fixture';

const env=parse(readFileSync('.env.vercel-portfolio'));
assert.equal(env.SUPABASE_URL,'https://abkriggtyhbxbhkegbjl.supabase.co');
for(const [key,value] of Object.entries(env)) process.env[key]=value;
process.env.APP_ORIGIN='https://example.invalid';
process.env.LEADFORGE_SERVERLESS='true';
process.env.DEMO_TTL_MINUTES='15';
process.env.DEMO_RATE_SECRET=randomBytes(32).toString('hex');
const worker=process.argv[2]==='drain';
process.env.DATABASE_URL=worker?env.LEADFORGE_WORKER_DATABASE_URL:env.LEADFORGE_API_DATABASE_URL;
const {assertHostedRuntime}=await import('../apps/api/src/demo');
assertHostedRuntime(worker?'worker':'web');
const {pool,meterPool,transaction}=await import('../apps/api/src/db');
const {closeDemoPool}=await import('../apps/api/src/services/public-demo');

async function drain() {
  await new Promise<void>((resolve,reject)=>{
    const child=spawn(process.execPath,['--import','tsx','tests/vercel-hosted.local.ts','drain'],{stdio:'inherit',windowsHide:true});
    child.once('error',reject);
    child.once('exit',code=>code===0?resolve():reject(new Error('Worker invocation failed')));
  });
}

async function waitForWork<T>(read:()=>Promise<T|null>,message:string):Promise<T> {
  for(let attempt=0;attempt<8;attempt++) {
    const completed=await read();
    if(completed!==null) return completed;
    await drain();
  }
  throw new Error(message);
}

async function runApi() {
  const {createApp}=await import('../apps/api/src/http');
  const server=createApp().listen(0,'127.0.0.1');
  try {
    await once(server,'listening');
    const address=server.address();
    assert.ok(address&&typeof address!=='string');
    const base=`http://127.0.0.1:${address.port}/api/v1`;
    async function call<T>(path:string,status=200,token='',method='GET',body?:object,key?:string) {
      const response=await fetch(base+path,{method,headers:{Origin:'https://example.invalid',
        ...(token?{Authorization:'Bearer '+token}:{}),...(body?{'Content-Type':'application/json'}:{}),...(key?{'Idempotency-Key':key}:{})},
        body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(120_000)});
      const result=await response.json();
      assert.equal(response.status,status,method+' '+path+' '+String(result.error?.code??''));
      return result as T;
    }
    await call('/health/ready');
    assert.equal((await call<{directUploads:boolean}>('/config')).directUploads,true);
    const session=()=>call<{access_token:string}>('/demo/sessions',201,'','POST',{});
    const a=await session(),b=await session();
    const [aWorkspace]=await call<Workspace[]>('/workspaces',200,a.access_token);
    const [bWorkspace]=await call<Workspace[]>('/workspaces',200,b.access_token);
    assert.notEqual(aWorkspace.id,bWorkspace.id);
    const prefix='/workspaces/'+aWorkspace.id;
    const get=<T,>(path:string,status=200,method='GET',body?:object,key?:string)=>call<T>(prefix+path,status,a.access_token,method,body,key);
    await call(prefix+'/leads',404,b.access_token);
    console.log('Two hosted workspaces admitted and isolated');

    const pdf=pricingPdf(['Cedar pricing overview.','Cedar redesign costs USD 8,765.'],5*1024*1024);
    const reserve=(name:string)=>get<{id:string;bucket:string;path:string;mediaType:string}>('/document-uploads',201,'POST',{name,bytes:pdf.length,visibility:'workspace'});
    const target=await reserve('Vercel synthetic pricing.pdf');
    const transfer=(token:string)=>fetch(`${env.SUPABASE_URL}/storage/v1/object/${target.bucket}/${target.path}`,{method:'POST',
      headers:{apikey:env.SUPABASE_PUBLISHABLE_KEY,Authorization:'Bearer '+token,'Content-Type':target.mediaType,'x-upsert':'false'},
      body:new Uint8Array(pdf),signal:AbortSignal.timeout(120_000)});
    const denied=await transfer(b.access_token);
    assert.equal(denied.ok,false,'Foreign workspace upload must be blocked');
    await denied.body?.cancel();
    const uploaded=await transfer(a.access_token);
    assert.ok(uploaded.ok,`Storage upload returned ${uploaded.status}`);
    await uploaded.body?.cancel();
    const result=await get<{id:string;duplicate:boolean}>('/document-uploads/'+target.id+'/complete',202,'POST',{});
    assert.deepEqual(result,{id:target.id,duplicate:false});
    assert.deepEqual(await get('/document-uploads/'+target.id+'/complete',202,'POST',{}),result);
    await waitForWork(async()=>{
      const state=(await get<KnowledgeDocument[]>('/documents')).find(doc=>doc.id===target.id)?.state;
      assert.notEqual(state,'Failed','Uploaded document indexing failed');
      return state==='Indexed'?true:null;
    },'The uploaded PDF did not index after repeated worker invocations.');
    const answer=await get<KnowledgeAnswer>('/ai/chat',200,'POST',{question:'What does the Cedar redesign cost?'});
    assert.ok(answer.citations.some(source=>source.documentId===target.id&&source.page===2));
    const others=await call<KnowledgeAnswer>('/workspaces/'+bWorkspace.id+'/ai/chat',200,b.access_token,'POST',{question:'What does the Cedar redesign cost?'});
    assert.ok(!others.citations.some(source=>source.documentId===target.id));
    console.log(`Private ${pdf.length}-byte upload, repeat finalization and page citation passed`);

    const csv=readFileSync('docs/leadforge/fixtures/lead-import.csv','utf8');
    const {created:[leadId]}=await get<{created:string[]}>('/leads/import',200,'POST',{mode:'commit',csv},'vercel-import-test');
    const qualification=await get<Job>('/ai/qualify',202,'POST',{leadId},'vercel-qualification-test');
    const interrupted=await import('../apps/api/src/db').then(({connectDatabase})=>connectDatabase(env.LEADFORGE_WORKER_DATABASE_URL,env.DATABASE_CA_BASE64,1));
    try {
      const marked=await transaction(db=>db.query(`update jobs set state='running',attempts=1,updated_at=now()-interval '2 minutes'
         where workspace_id=$1 and id=$2 and state='queued'`,[aWorkspace.id,qualification.id]),undefined,interrupted);
      assert.equal(marked.rowCount,1);
      await Promise.all([drain(),drain()]);
      const countResult=()=>transaction(db=>db.query(`select j.state,j.attempts,
        (select count(*)::int from qualifications where workspace_id=j.workspace_id and id=j.id) as results
        from jobs j where j.workspace_id=$1 and j.id=$2`,[aWorkspace.id,qualification.id]),undefined,interrupted);
      const records=await waitForWork(async()=>{
        const result=await countResult();
        return result.rows[0].state==='complete'?result:null;
      },'The abandoned qualification did not recover.');
      await drain();
      assert.deepEqual((await countResult()).rows,records.rows);
      assert.deepEqual(records.rows,[{state:'complete',attempts:2,results:1}]);
    }finally{await interrupted.end();}
    await get('/leads/'+leadId+'/review',200,'POST',{qualificationId:qualification.id,decisions:{service:'accept',budget:'accept',currency:'accept',timeline:'accept'},status:'Qualified'});
    await get('/leads/'+leadId,200,'PATCH',{permission:'Permitted'});
    const draftJob=await get<Job>('/ai/drafts',202,'POST',{leadId},'vercel-draft-test');
    await waitForWork(async()=>{
      const latest=await get<Job>('/jobs/'+draftJob.id);
      assert.notEqual(latest.state,'failed',latest.error??'Sample draft failed');
      return latest.state==='complete'?true:null;
    },'The outreach draft did not complete.');
    const draft=await get<Draft>('/drafts/'+draftJob.id);
    assert.equal(draft.provider,'AI sample output');
    const approval={recipient:draft.recipient,subject:draft.subject,version:draft.version};
    await get('/actions/'+draftJob.id+'/approve',200,'POST',approval);
    assert.equal((await get<{status:string}>('/actions/'+draftJob.id+'/deliver',200,'POST',{...approval,confirmed:true})).status,'Simulated');
    const deal=await get<{id:string}>('/leads/'+leadId+'/convert',201,'POST',{title:'Meridian redesign',amount:6000,currency:'USD'},'vercel-convert-test');
    await get('/deals/'+deal.id+'/stage',200,'PATCH',{stage:'Proposal',version:1});
    await get('/deals/'+deal.id+'/stage',200,'PATCH',{stage:'Won',version:2,reason:'Synthetic approval'});
    assert.equal((await get<Report>('/reports/summary')).wonRevenue,42500);
    const task=await get<{id:string}>('/tasks',201,'POST',{title:'Confirm kickoff',priority:'Medium',due:'2026-11-23',dealId:deal.id});
    await get('/tasks/'+task.id,200,'PATCH',{completed:true});
    const reply=await get<{id:string}>('/activities',201,'POST',{leadId,title:'Sample opt-out',body:'Please stop contacting me.',direction:'Incoming',occurredAt:'2026-11-24T12:00:00Z'});
    await get('/rules',200,'POST',{name:'Suppress outreach',trigger:'Outreach opt-out',enabled:true,conditions:[],actions:[{type:'suppress_outreach'}]});
    await get('/activities/'+reply.id+'/opt-out',200,'POST',{confirmed:true});
    await waitForWork(async()=>{
      const history=await get<{history:AutomationRun[]}>('/rules');
      return history.history.some(run=>run.state==='Complete'&&run.trigger==='Outreach opt-out')?true:null;
    },'The opt-out automation did not complete.');
    await get('/actions/'+draftJob.id+'/deliver',422,'POST',{...approval,confirmed:true});
    await get('/documents/'+target.id,202,'DELETE');
    await waitForWork(async()=>!(await get<KnowledgeDocument[]>('/documents')).some(doc=>doc.id===target.id)?true:null,
      'The uploaded document was not removed.');
    console.log('Serverless portfolio CRM, durable interrupted job recovery, idempotence, automation, opt-out, and document removal passed');
  } finally {server.closeAllConnections();server.close();}
}

try {
  if(worker) {
    const {drainPortfolioWork}=await import('../apps/worker/src/vercel-drain');
    await drainPortfolioWork();
  } else await runApi();
} finally {await Promise.all([pool.end(),meterPool.end(),closeDemoPool()]);}
