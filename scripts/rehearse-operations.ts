import assert from 'node:assert/strict';
import { spawn,spawnSync,type ChildProcess } from 'node:child_process';
import { randomBytes,randomUUID } from 'node:crypto';
import { cpus,totalmem } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { once } from 'node:events';
import { appendFileSync,existsSync,mkdirSync,rmSync,writeFileSync } from 'node:fs';
import { Pool } from 'pg';
import { analyticsSql } from '../apps/api/src/services/analytics';
import { localToken } from '../apps/api/src/auth';
import { migrate } from './migrations';

const soak=process.argv.includes('--soak');
const benchOnly=process.argv.includes('--bench');
const project='leadforge-'+(soak?'soak-':'operations-check-')+randomUUID().slice(0,8);
const compose=['compose','-p',project,'-f','compose.yaml','-f',soak?'deploy/render/compose.soak.yaml':'deploy/render/compose.check.yaml'];
if(!soak&&!benchOnly) compose.push('-f','deploy/render/compose.recovery.yaml');
const profile=soak?{db:55442,auth:55441,redis:55380,storage:55444,api:4083}:{db:56432,auth:56431,redis:56380,storage:56434,api:4081};
const databaseUrl='postgres://postgres:leadforge_local@127.0.0.1:'+profile.db+'/leadforge';
const auth='http://127.0.0.1:'+profile.auth,api='http://127.0.0.1:'+profile.api+'/api/v1';
const db=new Pool({connectionString:databaseUrl,connectionTimeoutMillis:3000,max:3});
const children:ChildProcess[]=[];
const day='2026-11-30';
const tenants:{w:string;user:string;token:string;refresh:string;expires:number;leads:string[]}[]=[];
let childError=false;
let stopping=false;
const memory=new Map<string,number>();
const runStarted=Date.now();
const soakDirectory=process.env.LEADFORGE_SOAK_ARTIFACTS||'.local/soak';
const sampleFile=join(soakDirectory,'samples.jsonl');
const stopFile=join(soakDirectory,'stop');
const statusFile=join(soakDirectory,'run.json');
let workloadStart=0;
if(soak) {
  mkdirSync(soakDirectory,{recursive:true});
  rmSync(stopFile,{force:true});
  writeFileSync(statusFile,JSON.stringify({project,pid:process.pid,startedAt:new Date(runStarted),state:'starting'}));
  writeFileSync(sampleFile,'');
  for(const signal of ['SIGINT','SIGTERM'] as const) process.on(signal,()=>{stopping=true;});
}

function docker(args:string[],capture=false) {
  const command=spawnSync('docker',[...compose,...args],{encoding:'utf8',stdio:capture?'pipe':'inherit',windowsHide:true,timeout:120000});
  if(command.status!==0) throw new Error('Disposable Docker operation failed.');
  return command.stdout?.trim()||'';
}
function start(entry:string,overrides:Record<string,string>={}) {
  const child=spawn(process.execPath,['--import','tsx',...(soak?['--import','./scripts/soak-metrics.ts']:[]),entry],
    {windowsHide:true,stdio:soak?['ignore','ignore','inherit','ipc']:['ignore','ignore','inherit'],env:{
    ...process.env,DATABASE_URL:databaseUrl,DATABASE_CA_BASE64:'',LOCAL_AUTH_URL:auth,REDIS_URL:'redis://127.0.0.1:'+profile.redis,
    HOSTED_DEMO:'false',LOCAL_DEMO:'true',NODE_ENV:'test',SUPABASE_URL:'',LOG_LEVEL:'',
    AI_PROVIDER:'sample',EMBEDDING_PROVIDER:'sample',GOOGLE_CLIENT_ID:'',GOOGLE_CLIENT_SECRET:'',
    GOOGLE_LIVE_OUTREACH:'false',GOOGLE_LIVE_INVITES:'false',PORT:String(profile.api),
    SUPABASE_STORAGE_URL:'http://127.0.0.1:'+profile.storage,SUPABASE_STORAGE_SERVICE_KEY:'',
    SOAK_SAMPLE_FAULTS:String(soak),SOAK_FAULT_WORKSPACE:tenants[0]?.w||'',...overrides,
  }});
  child.on('message',(msg:{rssMiB?:number})=>{if(typeof msg.rssMiB==='number') memory.set(entry,msg.rssMiB);});
  child.once('error',()=>{childError=true;});
  children.push(child);
  return child;
}
async function request(url:string,options:RequestInit={},status=200) {
  const res=await fetch(url,{...options,signal:AbortSignal.timeout(10000)});
  assert.equal(res.status,status,'Unexpected status for '+new URL(url).pathname.replace(/[a-f0-9-]{36}/g,':id'));
  return res.json();
}
async function seed() {
  const admin='Bearer '+localToken('service_role');
  for(let index=0;index<10;index++) {
    const email='workload-'+index+'@example.test',password=randomBytes(24).toString('hex'),w=randomUUID();
    const options={method:'POST',headers:{'Content-Type':'application/json'}};
    const {id:user}=await request(auth+'/admin/users',{...options,headers:{...options.headers,Authorization:admin},
      body:JSON.stringify({email,password,email_confirm:true})});
    const session=await request(auth+'/token?grant_type=password',{...options,body:JSON.stringify({email,password})});
    const client=await db.connect();
    try {
      await client.query('begin');
      await client.query('set local search_path=leadforge,public,extensions');
      await client.query('insert into profiles(id,name,email) values($1,$2,$3)',[user,'Synthetic owner '+index,email]);
      await client.query('insert into workspaces(id,name,created_by,demo_date) values($1,$2,$3,$4)',[w,'Load tenant '+index,user,day]);
      await client.query("insert into memberships values($1,$2,'owner')",[w,user]);
      const company=randomUUID();
      await client.query('insert into companies(workspace_id,id,name) values($1,$2,$3)',[w,company,'Synthetic company '+index]);
      await client.query(`insert into contacts(workspace_id,company_id,name,email)
        select $1,$2,'Prospect '||n,'prospect-'||n||'@example.test' from generate_series(1,1000) n`,[w,company]);
      const leads=(await client.query<{id:string}>(`insert into leads(workspace_id,contact_id,owner_id,source,created_on,status,brief)
        select $1,id,$2,case when row_number() over(order by id)%2=0 then 'Referral' else 'Inbound' end,
        $3::date-(row_number() over(order by id)%60)::int,'Qualified','We need a website redesign. Our budget is USD 5,000.'
        from contacts where workspace_id=$1 returning id`,[w,user,day])).rows.map(item=>item.id);
      await client.query(`insert into deals(workspace_id,lead_id,owner_id,title,amount,currency,stage,probability,created_on,stage_entered,expected_close,closed_on)
        select $1,lead,$2,'Opportunity '||n,n*50,case when n%3=0 then 'EUR' else 'USD' end,
          case when n%5=0 then 'Won' when n%5=1 then 'Lost' else 'Qualified' end,
          case when n%5=0 then 1 when n%5=1 then 0 else .3 end,$3::date-60,$3::date-12,$3::date+(n%90)::int,
          case when n%5<2 then $3::date-12 end
        from unnest($4::uuid[]) with ordinality as t(lead,n)`,[w,user,day,leads.slice(0,250)]);
      await client.query(`insert into deal_history(workspace_id,deal_id,stage,actor_id,moved_on)
        select workspace_id,id,stage,$2,stage_entered from deals where workspace_id=$1`,[w,user]);
      await client.query(`insert into tasks(workspace_id,lead_id,owner_id,title,priority,due,created_on,completed_on)
        select $1,lead,$2,'Prospect follow-up','Medium',$3::date-1,$3::date-5,case when n%3=0 then $3::date-2 end
        from unnest($4::uuid[]) with ordinality as t(lead,n)`,[w,user,day,leads.slice(0,100)]);
      await client.query('commit');
      tenants.push({w,user,token:session.access_token,refresh:session.refresh_token,expires:Date.now()+session.expires_in*1000,leads});
    } catch(error) {await client.query('rollback');throw error;}
    finally {client.release();}
  }
  await db.query('analyze leadforge.leads; analyze leadforge.deals; analyze leadforge.deal_history; analyze leadforge.tasks');
}

async function measure(name:string,run:(index:number)=>Promise<unknown>,count:number) {
  const times:number[]=[];
  const start=performance.now();
  await Promise.all(Array.from({length:20},(_,offset)=>(async()=>{
    for(let i=offset;i<count;i+=20) {
      const before=performance.now();
      await run(i);
      times.push(performance.now()-before);
    }
  })()));
  times.sort((a,b)=>a-b);
  const round=(n:number)=>Math.round(n*10)/10;
  console.log(JSON.stringify({name,count,concurrency:20,p50_ms:round(times[Math.ceil(count*.5)-1]),
    p95_ms:round(times[Math.ceil(count*.95)-1]),max_ms:round(times.at(-1)!),errors:0,elapsed_ms:round(performance.now()-start)}));
}

async function explain() {
  const client=await db.connect();
  const {w,user}=tenants[0];
  try {
    await client.query('begin');
    await client.query('set local search_path=leadforge,public,extensions; set local role authenticated');
    await client.query("select set_config('request.jwt.claim.sub',$1,true)",[user]);
    const {rows}=await client.query('explain (analyze,buffers,format json) '+analyticsSql,[w,'2026-11-01',day,day,null,null,null,null,true]);
    const measured=rows[0]['QUERY PLAN'][0];
    const indexes=new Set<string>();
    function read(node:{'Index Name'?:string;Plans?:typeof node[]}) {
      if(node['Index Name']) indexes.add(node['Index Name']);
      node.Plans?.forEach(read);
    }
    read(measured.Plan);
    console.log(JSON.stringify({name:'analytics SQL',execution_ms:measured['Execution Time'],planning_ms:measured['Planning Time'],
      buffer_hits:measured.Plan['Shared Hit Blocks'],indexes:[...indexes].sort()}));
  } finally {await client.query('rollback');client.release();}
}

async function backup() {
  const fixtures=[
    {workspace:tenants[0],id:randomUUID(),text:'Aster migration costs USD 3,400.'},
    {workspace:tenants[1],id:randomUUID(),text:'Aster migration costs USD 7,600.'},
  ];
  for(const item of fixtures) await db.query(`insert into leadforge.documents(workspace_id,id,uploader_id,name,body,media_type,visibility)
    values($1,$2,$3,'Private pricing.md',$4,'text/markdown','staff')`,[item.workspace.w,item.id,item.workspace.user,item.text]);
  const originalWorker=start('apps/worker/src/worker.ts');
  let originalsReady=false;
  for(let i=0;i<40;i++) {
    const indexed=await db.query("select id from leadforge.documents where state='Indexed' and stored");
    if(indexed.rowCount===2) {originalsReady=true;break;}
    await wait(250);
  }
  assert.ok(originalsReady,'Both private originals must be indexed before backup');
  await stopChild(originalWorker);
  const pending=randomUUID(),tenant=tenants[0];
  await db.query("insert into leadforge.jobs(workspace_id,id,actor_id,lead_id,kind) values($1,$2,$3,$4,'qualify')",
    [tenant.w,pending,tenant.user,tenant.leads[0]]);
  await db.query('insert into leadforge.outbox(workspace_id,job_id) values($1,$2)',[tenant.w,pending]);
  const began=performance.now();
  const restoreUrl=databaseUrl.replace(/leadforge$/,'leadforge_restore');
  const restored=new Pool({connectionString:restoreUrl,max:1});
  try {
    docker(['exec','-T','db','pg_dump','-U','postgres','-Fc','-f','/tmp/leadforge-operations.dump','leadforge'],true);
    docker(['exec','-T','-u','root','db','tar','--xattrs','--xattrs-include=*','-cf','/tmp/private-storage.tar','-C','/recovery/source','.'],true);
    docker(['exec','-T','db','createdb','-U','postgres','-T','template0','leadforge_restore'],true);
    const restoreBegan=performance.now();
    docker(['exec','-T','db','pg_restore','-U','postgres','--exit-on-error','-d','leadforge_restore','/tmp/leadforge-operations.dump'],true);
    docker(['exec','-T','-u','root','db','tar','--xattrs','--xattrs-include=*','-xf','/tmp/private-storage.tar','-C','/recovery/restored'],true);
    docker(['--profile','restore','up','-d','--no-deps','--wait','--wait-timeout','45','storage-restore'],true);
    const checksum="select count(*)::int count,md5(string_agg(id::text||':'||source,',' order by id)) digest from leadforge.leads";
    const expected=(await db.query(checksum)).rows[0];
    assert.equal(expected.count,10000);
    assert.deepEqual((await restored.query(checksum)).rows[0],expected);
    const handle=await restored.connect();
    try {
      await handle.query('begin; set local role authenticated');
      await handle.query("select set_config('request.jwt.claim.sub',$1,true)",[tenants[0].user]);
      assert.equal((await handle.query('select count(*)::int count from leadforge.leads')).rows[0].count,1000);
      const vectors=await handle.query(`select document_id,extensions.vector_dims(embedding) dims from leadforge.document_chunks`);
      assert.deepEqual(vectors.rows,[{document_id:fixtures[0].id,dims:384}]);
    } finally {await handle.query('rollback');handle.release();}
    const metadata=(await restored.query(`select (select count(*)::int from public.leadforge_migrations) migrations,
      (select count(*)::int from auth.users) users, (select count(*)::int from leadforge.deals) deals,
      (select count(*)::int from leadforge.tasks) tasks, exists(select 1 from pg_extension where extname='vector') vector`)).rows[0];
    assert.deepEqual(metadata,{migrations:13,users:10,deals:2500,tasks:1000,vector:true});
    for(const item of fixtures) {
      const object='http://127.0.0.1:56435/object/authenticated/leadforge-knowledge/'+item.workspace.w+'/'+item.id;
      const verified=await fetch(object,{headers:{Authorization:'Bearer '+localToken('service_role')},signal:AbortSignal.timeout(5000)});
      assert.equal(verified.status,200);
      assert.equal(await verified.text(),item.text);
      const denied=await fetch(object,{headers:{Authorization:'Bearer '+tenants[1].token},signal:AbortSignal.timeout(5000)});
      assert.ok([400,401,403,404].includes(denied.status),'Unprivileged direct object read was denied');
    }
    const restoredWorker=start('apps/worker/src/worker.ts',{DATABASE_URL:restoreUrl,SUPABASE_STORAGE_URL:'http://127.0.0.1:56435'});
    let recovered=false;
    try {
      for(let i=0;i<50;i++) {
        const item=await restored.query("select id from leadforge.jobs where id=$1 and state='complete'",[pending]);
        if(item.rowCount===1) {recovered=true;break;}
        await wait(250);
      }
      assert.ok(recovered,'The restored worker must complete the pending job');
      assert.equal((await restored.query('select id from leadforge.qualifications where id=$1',[pending])).rowCount,1);
    } finally {await stopChild(restoredWorker);}
    console.log(JSON.stringify({name:'combined backup and restore',leads:expected.count,rls_visible:1000,...metadata,
      private_originals:2,vectors:2,recovered_pending_jobs:1,recovery_ms:Math.round(performance.now()-restoreBegan),
      elapsed_ms:Math.round(performance.now()-began)}));
  } finally {
    await restored.end();
    await db.query('delete from leadforge.outbox where job_id=$1',[pending]);
    await db.query('delete from leadforge.jobs where id=$1',[pending]);
  }
}

async function stopChild(worker:ChildProcess) {
  if(worker.exitCode!==null||worker.signalCode) return;
  const finished=once(worker,'exit',{signal:AbortSignal.timeout(10000)});
  worker.kill();
  await finished;
}

type WorkspaceCall=(i:number,path:string,init?:RequestInit,status?:number)=>Promise<unknown>;
async function soakWorkload(call:WorkspaceCall,initialWorker:ChildProcess) {
  let worker=initialWorker,restarts=0,errors=0,duplicates=0,cycle=0;
  const duration=48*60*60*1000;
  const json={method:'POST',headers:{'Content-Type':'application/json'}};
  for(let i=0;i<tenants.length;i++) await call(i,'/rules',{...json,body:JSON.stringify({name:'Synthetic soak follow-up',
    trigger:'Lead qualification completed',enabled:true,conditions:[],actions:[{type:'create_follow_up',title:'Soak qualification review',dueDays:1,priority:'Medium'}]})});
  workloadStart=Date.now();
  writeFileSync(statusFile,JSON.stringify({project,pid:process.pid,startedAt:new Date(workloadStart),
    scheduledEndAt:new Date(workloadStart+duration),state:'running',api,intervalSeconds:90}));
  while(!stopping&&Date.now()-workloadStart<duration) {
    const began=Date.now();
    for(const tenant of tenants) {
      if(tenant.expires-Date.now()>180000) continue;
      const next=await request(auth+'/token?grant_type=refresh_token',{...json,body:JSON.stringify({refresh_token:tenant.refresh})});
      tenant.token=next.access_token;
      tenant.refresh=next.refresh_token;
      tenant.expires=Date.now()+next.expires_in*1000;
    }
    const timings:number[]=[];
    const probe=async(run:()=>Promise<void>)=>{
      const start=performance.now();
      try {await run();timings.push(performance.now()-start);}
      catch {errors++;}
    };
    await Promise.all(tenants.flatMap((tenant,i)=>[
      probe(async()=>{await call(i,cycle%2===0?'/reports/analytics?from=2026-11-01&to='+day:'/leads?limit=25');}),
      probe(async()=>{
        const input={...json,headers:{...json.headers,'Idempotency-Key':'soak-'+project+'-'+cycle+'-'+i},
          body:JSON.stringify({leadId:tenant.leads[cycle%tenant.leads.length]})};
        const first=await call(i,'/ai/qualify',input,202) as {id:string};
        const replay=await call(i,'/ai/qualify',input,202) as {id:string};
        if(first.id!==replay.id) duplicates++;
      }),
    ]));
    if(cycle===1||cycle>1&&cycle%160===0||worker.exitCode!==null) {
      await stopChild(worker);
      worker=start('apps/worker/src/worker.ts');
      restarts++;
    }
    const stats=(await db.query(`select (select count(*)::int from pg_stat_activity where datname=current_database()) connections,
      count(*)::int admitted,count(*) filter(where state in ('queued','running'))::int pending,
      count(*) filter(where state='failed')::int failed,count(*) filter(where state='complete')::int completed,
      coalesce(extract(epoch from now()-min(created_at) filter(where state in ('queued','running')))::int,0) oldest_seconds,
      (select count(*)::int from leadforge.ai_requests where status='failed') failed_attempts,
      (select count(*)::int from leadforge.rule_action_runs where state='Complete') workflow_effects,
      (select count(*)::int from (select result->>'id' from leadforge.rule_action_runs where state='Complete'
        group by result->>'id' having count(*)>1) copies) duplicate_effects,
      coalesce((select round(percentile_cont(.95) within group(order by extract(epoch from j.updated_at-j.created_at))::numeric,2)
      from leadforge.jobs j where state='complete' and updated_at>now()-interval '15 minutes'),0)::float8 p95_job_seconds
      from leadforge.jobs`)).rows[0];
    timings.sort((a,b)=>a-b);
    const sample={at:new Date(),elapsedSeconds:Math.round((Date.now()-workloadStart)/1000),cycle,errors,duplicates,restarts,
      requestP95Ms:Math.round(timings[Math.ceil(timings.length*.95)-1]||0),rssMiB:Object.fromEntries(memory),...stats};
    appendFileSync(sampleFile,JSON.stringify(sample)+'\n');
    cycle++;
    while(!stopping&&Date.now()<began+90000&&Date.now()-workloadStart<duration) {
      stopping=existsSync(stopFile);
      await wait(1000);
    }
  }
  if(!stopping) {
    for(let i=0;i<90;i++) {
      const unfinished=await db.query("select 1 from leadforge.jobs where state in ('queued','running') union all select 1 from leadforge.rule_action_runs where state='Queued' limit 1");
      if(!unfinished.rowCount) break;
      await wait(1000);
    }
    const final=(await db.query(`select count(*) filter(where state<>'complete')::int unfinished,
      (select count(*)::int from leadforge.rule_action_runs where state in ('Queued','Failed')) unresolved_actions,
      (select count(*)::int from (select result->>'id' from leadforge.rule_action_runs where state='Complete'
        group by result->>'id' having count(*)>1) copies) duplicate_effects from leadforge.jobs`)).rows[0];
    assert.deepEqual({errors,duplicates,...final},{errors:0,duplicates:0,unfinished:0,unresolved_actions:0,duplicate_effects:0});
  }
  writeFileSync(statusFile,JSON.stringify({project,startedAt:new Date(workloadStart),state:stopping?'stopped':'complete',
    elapsedSeconds:Math.round((Date.now()-workloadStart)/1000),errors,duplicates,restarts,cycles:cycle}));
}

try {
  console.log(JSON.stringify({host:process.platform,cpu:cpus()[0].model,threads:cpus().length,memory_GiB:Math.round(totalmem()/1024**3),node:process.version,
    workspaces:10,leads_per_workspace:1000,deals_per_workspace:250,tasks_per_workspace:100}));
  docker(['up','-d','--wait','--wait-timeout','45']);
  await migrate(db);
  await seed();
  // Take the consistent snapshot before starting the application workers.
  if(!soak&&!benchOnly) await backup();
  start('apps/api/src/server.ts');
  const worker=start('apps/worker/src/worker.ts');
  let ready=false;
  for(let i=0;i<40&&!ready;i++) {
    if(childError) throw new Error('A local rehearsal process could not start.');
    ready=await fetch(api+'/health/ready',{signal:AbortSignal.timeout(3000)}).then(res=>res.ok).catch(()=>false);
    if(!ready) await wait(250);
  }
  assert.equal(ready,true,'Rehearsal API readiness');
  const call:WorkspaceCall=(index,path,extra={},status=200)=>{
    const tenant=tenants[index%tenants.length];
    return request(api+'/workspaces/'+tenant.w+path,{...extra,headers:{Authorization:'Bearer '+tenant.token,...extra.headers}},status);
  };
  if(soak) await soakWorkload(call,worker);
  else {
  for(const path of ['/leads?limit=25','/reports/analytics?from=2026-11-01&to='+day]) await call(0,path);
  await explain();
  await measure('CRM lead page',i=>call(i,'/leads?limit=25'),240);
  await measure('Analytics report',i=>call(i,'/reports/analytics?from=2026-11-01&to='+day),240);
  await measure('Qualification job acknowledgement',i=>call(i,'/ai/qualify',{method:'POST',
    headers:{'Idempotency-Key':randomUUID(),'Content-Type':'application/json'},
    body:JSON.stringify({leadId:tenants[i%10].leads[Math.floor(i/10)]})},202),200);
  const waiting=await db.query("select state,count(*)::int count from leadforge.jobs group by state order by state");
  console.log(JSON.stringify({name:'queue after benchmark',jobs:waiting.rows}));
  if(!benchOnly) {
  assert.ok(waiting.rows.some(row=>row.state==='queued'||row.state==='running'),'The interrupted worker must have pending jobs.');
  const interrupted=once(worker,'exit',{signal:AbortSignal.timeout(6000)});
  worker.kill();
  await interrupted;
  const restart=performance.now();
  start('apps/worker/src/worker.ts');
  let state:{total:number;completed:number;outputs:number}|undefined;
  for(let attempt=0;attempt<80;attempt++) {
    state=(await db.query(`select count(*)::int total,count(*) filter(where state='complete')::int completed,
      (select count(*)::int from leadforge.qualifications) outputs from leadforge.jobs`)).rows[0];
    if(state?.completed===200) break;
    await wait(1000);
  }
  assert.deepEqual(state,{total:200,completed:200,outputs:200});
  console.log(JSON.stringify({name:'worker interruption and backlog recovery',...state,elapsed_ms:Math.round(performance.now()-restart)}));
  }
  }
} catch(error) {
  if(soak) writeFileSync(statusFile,JSON.stringify({project,state:'failed',startedAt:new Date(workloadStart||runStarted),
    elapsedSeconds:Math.round((Date.now()-(workloadStart||runStarted))/1000),reason:error instanceof Error?error.message:'Soak failed'}));
  throw error;
} finally {
  for(const child of children) if(child.exitCode===null) child.kill();
  await db.end();
  docker([...(soak||benchOnly?[]:['--profile','restore']),'down','-v','--remove-orphans']);
}
