import { createHash,createHmac,randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type { PoolClient } from 'pg';
import { demoFixtures,demoId,seedDemoAgency } from '../../../../scripts/demo-fixtures';
import { connectDatabase,first,transaction } from '../db';
import { publicDemo,publicDemoConfig } from '../demo';
import { ApiError,required } from '../domain';
import { portfolioDocumentBytes,portfolioDocumentId,portfolioReply,portfolioReplyId } from '../portfolio-ai';
import { clearDocumentPrefix } from '../storage';
import { errorCode,logEvent } from '../telemetry';
import { lockWorkspace } from './lifecycle';

const emailFor=(id:string)=>'visitor-'+id+'@demo.leadforge.example';
const clientOptions={
  auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false},
  global:{fetch:(input:RequestInfo|URL,init?:RequestInit)=>fetch(input,{...init,redirect:'error',signal:AbortSignal.timeout(8000)})},
} as const;

let database:ReturnType<typeof connectDatabase>|undefined;
function provisionerPool() {
  if(!database) {
    database=connectDatabase(publicDemoConfig().dbUrl,process.env.DATABASE_CA_BASE64,3);
    database.on('error',error=>logEvent('demo_database_error',{code:errorCode(error)}));
  }
  return database;
}
export async function closeDemoPool() { await database?.end(); }

export async function demoDatabaseReady() {
  if(!publicDemo) return true;
  const check=await provisionerPool().query<{ready:boolean}>(`select
    session_user='lf_demo_provisioner' and has_table_privilege('leadforge.demo_visitors','INSERT') ready`);
  return check.rows[0]?.ready===true;
}

function clients() {
  const {auth,adminKey}=publicDemoConfig();
  return {
    admin:createClient(auth.url,adminKey,clientOptions).auth.admin,
    visitor:createClient(auth.url,auth.key,clientOptions).auth,
  };
}

export async function startPublicDemo(ip:string,admitGemini=false) {
  const config=publicDemoConfig();
  const clientKey=createHmac('sha256',config.rateSecret).update(ip).digest('hex');
  const dbPool=provisionerPool();
  const reservation=await transaction(async db=>{
    await db.query('select pg_advisory_xact_lock(71943451)');
    const totals=required(await first<{hourly:number;recent:number;active:number}>(db,`select
      count(*) filter (where client_key=$1 and created_at>now()-interval '1 hour')::int hourly,
      count(*) filter (where created_at>now()-interval '5 minutes')::int recent,
      count(*) filter (where cleaned_at is null)::int active
      from demo_visitors`,[clientKey]));
    if(totals.hourly>=config.perHour) throw new ApiError(429,'DEMO_RATE_LIMIT','This network has reached the demo start limit. Try again within an hour.');
    if(totals.recent>=20||totals.active>=config.maxWorkspaces) {
      throw new ApiError(429,'DEMO_CAPACITY','The demo is busy. Try again in a few minutes.');
    }
    const timing="now()+$2::int*interval '1 minute',now()+interval '2 minutes'";
    return required(await first<{id:string;expires_at:Date}>(db,admitGemini?`insert into demo_visitors(client_key,expires_at,cleanup_at,gemini_admitted_at)
      values($1,${timing},now()) returning id,expires_at`:`insert into demo_visitors(client_key,expires_at,cleanup_at)
      values($1,${timing}) returning id,expires_at`,[clientKey,config.ttlMinutes]));
  },undefined,dbPool);
  const id=reservation.id;
  const email=emailFor(id);
  const password=randomBytes(32).toString('hex');
  const {admin,visitor}=clients();
  try {
    return await transaction(async db=>{
      const reserved=await first(db,'select 1 from demo_visitors where id=$1 and cleanup_at>clock_timestamp() for update',[id]);
      if(!reserved) throw new Error('Demo reservation expired');
      const created=await admin.createUser({id,email,password,email_confirm:true,
        user_metadata:{name:'Demo Visitor'},app_metadata:{leadforge_demo:id}});
      if(created.error||created.data.user?.id!==id) throw new Error('Demo Auth account could not be provisioned');
      await populate(db,id,email,admitGemini);
      const login=await visitor.signInWithPassword({email,password});
      if(login.error||!login.data.session||login.data.user?.id!==id) throw new Error('Demo session could not be issued');
      await db.query('update demo_visitors set cleanup_at=expires_at where id=$1',[id]);
      const {access_token,refresh_token}=login.data.session;
      return {access_token,refresh_token,expiresAt:reservation.expires_at};
    },undefined,dbPool);
  } catch(error) {
    logEvent('demo_provisioning_failed',{code:errorCode(error)});
    throw new ApiError(503,'DEMO_UNAVAILABLE','The demo could not start. Try again shortly.');
  }
}

async function populate(db:PoolClient,w:string,email:string,admitGemini:boolean) {
  await db.query("insert into profiles(id,name,email) values($1,'Demo Visitor',$2)",[w,email]);
  await db.query(`insert into workspaces(id,name,timezone,demo_date,created_by,public_demo_expires_at,ai_hourly_limit)
    select id,$2,$3,$4,id,expires_at,40 from demo_visitors where id=$1`,
    [w,demoFixtures.workspace.name,demoFixtures.timeZone,demoFixtures.asOf]);
  await db.query("insert into memberships(workspace_id,user_id,role) values($1,$1,'owner')",[w]);
  const owners=Object.fromEntries(demoFixtures.workspace.members.map(member=>[member.key,w]));
  await seedDemoAgency(db,w,owners,key=>demoId(w+':'+key),!admitGemini);
  if(admitGemini) await db.query(`insert into activities(workspace_id,id,lead_id,title,body,source,source_ref,date,direction)
    values($1,$2,$3,$4,$5,'Incoming email','portfolio-synthetic-reply',$6,'Incoming')`,
    [w,portfolioReplyId(w),demoId(w+':'+portfolioReply.lead),portfolioReply.title,portfolioReply.body,demoFixtures.asOf]);
  const bytes=await portfolioDocumentBytes();
  await db.query(`insert into documents(workspace_id,id,uploader_id,name,upload_bytes,content_hash,media_type,visibility)
    values($1,$2,$1,'Demo Agency Service Guide.md',$3,$4,'text/markdown','workspace')`,
    [w,portfolioDocumentId(w),bytes,createHash('sha256').update(bytes).digest('hex')]);
}

export async function expirePublicDemo() {
  if(!publicDemo) return;
  await transaction(async db=>{
    const candidate=await first<{id:string;attempts:number}>(db,`select id,attempts from demo_visitors
      where cleaned_at is null and cleanup_at<=clock_timestamp() order by cleanup_at limit 1 for update skip locked`);
    await db.query("delete from demo_visitors where cleaned_at<now()-interval '1 hour' and created_at<now()-interval '1 hour'");
    if(!candidate) return;
    const {id,attempts}=candidate;
    await lockWorkspace(db,id,true);
    await db.query('savepoint demo_cleanup');
    try {
      if(await first(db,'select 1 from workspaces where id=$1 and public_demo_expires_at>clock_timestamp()',[id])) {
        throw new Error('Demo workspace is still active');
      }
      if(!await clearDocumentPrefix(id)) return;
      await db.query('delete from workspaces where id=$1 and public_demo_expires_at<=clock_timestamp() and created_by=$1',[id]);
      await db.query('delete from profiles where id=$1 and email=$2',[id,emailFor(id)]);
      const {admin}=clients();
      const existing=await admin.getUserById(id);
      if(existing.error&&existing.error.status!==404) throw existing.error;
      if(existing.data.user?.app_metadata.leadforge_demo===id) {
        const deleted=await admin.deleteUser(id);
        if(deleted.error&&deleted.error.status!==404) throw deleted.error;
      }
      await db.query('update demo_visitors set cleaned_at=now() where id=$1',[id]);
    } catch(error) {
      await db.query('rollback to savepoint demo_cleanup');
      await db.query("update demo_visitors set attempts=attempts+1,cleanup_at=now()+$2::int*interval '1 second' where id=$1",
        [id,Math.min(600,2**Math.min(10,attempts+1))]);
      logEvent('demo_cleanup_retry',{code:errorCode(error),attempt:attempts+1});
    }
  },undefined,provisionerPool());
}
