import type { PoolClient } from 'pg';
import type { User } from '@supabase/supabase-js';
import { first,rows } from '../db';
import { ApiError,conflict,invalid,required } from '../domain';
import { loadDocument,removeDocument } from '../storage';

export async function lockWorkspace(db:PoolClient,w:string,exclusive=false) {
  await db.query(`select pg_advisory_xact_lock${exclusive?'':'_shared'}(hashtextextended($1,74))`,[w]);
}
export async function workingWorkspace(db:PoolClient,w:string,skipLocked=false) {
  if(skipLocked) {
    const lock=await first<{acquired:boolean}>(db,'select pg_try_advisory_xact_lock_shared(hashtextextended($1,74)) acquired',[w]);
    if(!lock?.acquired) return false;
  } else await lockWorkspace(db,w);
  return !!(await first(db,`select 1 from workspaces where id=$1 and deleting_at is null
    and (public_demo_expires_at is null or public_demo_expires_at>clock_timestamp())`,[w]));
}
export async function lockIdentity(db:PoolClient,actor:string,exclusive=false) {
  await db.query(`select pg_advisory_xact_lock${exclusive?'':'_shared'}(hashtextextended($1,75))`,[actor]);
}

const exportsByTable={
  companies:'',contacts:'',leads:'',activities:'',qualifications:'',deals:'',deal_history:'',tasks:'',
  drafts:'',draft_versions:'',approvals:'',deliveries:'',delivery_suppressions:'',rules:'',rule_versions:'',
  rule_events:'',rule_runs:'',rule_action_runs:'',notifications:'',reply_reviews:'',jobs:'',ai_requests:'',
  audit:'',gmail_threads:'',gmail_messages:'',google_meetings:'',assistant_turns:'',assistant_actions:'',
  documents:" - 'upload_bytes'",document_chunks:" - 'embedding'",
  invitations:" - 'token_hash'",
} as const;
const maxExportBytes=32*1024*1024;
const maxExportRows=25000;
async function exportTables(db:PoolClient,w:string,label:string,account=false,actor?:string) {
  const records:Record<string,unknown[]>={};
  let bytes=0,count=0;
  const tables=account?{assistant_turns:'',assistant_actions:'',notifications:'',ai_requests:''} as const:exportsByTable;
  for(const [table,omit] of Object.entries(tables)) {
    const clause=table==='notifications'?' and user_id=$3':
      account||table==='assistant_turns'||table==='assistant_actions'?' and actor_id=$3':'';
    const limit=maxExportRows-count+1;
    const values=clause?[w,limit,actor]:[w,limit];
    const result=await rows<{item:unknown;size:number}>(db,`with limited as (
      select to_jsonb(t)${omit} value from ${table} t where workspace_id=$1${clause} limit $2
    ), sized as (select value,octet_length(value::text) size from limited)
    select case when sum(size) over (rows unbounded preceding)<=$${values.length+1}
      then value else null end item,size from sized`,[...values,maxExportBytes-bytes]);
    count+=result.length;
    bytes+=result.reduce((sum,row)=>sum+row.size,0);
    if(bytes>maxExportBytes||count>maxExportRows) throw new ApiError(413,'EXPORT_LIMIT','This data set exceeds the in-app export limit. Contact the operator for an offline export.');
    records[table]=result.map(row=>row.item);
  }
  return {name:label,records,bytes};
}
export async function exportAccount(db:PoolClient,user:User) {
  await lockIdentity(db,user.id);
  if(!await first(db,'select 1 from auth.users where id=$1',[user.id])) conflict('This account is unavailable.');
  const memberships=await rows<{id:string;name:string;role:string}>(db,`select w.id,w.name,m.role from memberships m
    join workspaces w on w.id=m.workspace_id where m.user_id=$1 and w.deleting_at is null order by w.id limit 101`,[user.id]);
  if(memberships.length>100) throw new ApiError(413,'EXPORT_LIMIT','This account exceeds the in-app export limit.');
  const sections=[];
  let size=0;
  for(const member of memberships) {
    if(!await workingWorkspace(db,member.id)) continue;
    const {records,bytes}=await exportTables(db,member.id,member.name,true,user.id);
    size+=bytes;
    if(size>maxExportBytes) throw new ApiError(413,'EXPORT_LIMIT','This account exceeds the in-app export limit.');
    sections.push({...member,records});
  }
  const profile=await first(db,'select id,name,email from profiles where id=$1 and erased_at is null',[user.id]);
  return {generatedAt:new Date(),account:{id:user.id,email:user.email,createdAt:user.created_at,profile},workspaces:sections};
}

export async function workspaceExport(db:PoolClient,w:string,actor:string) {
  if(!await workingWorkspace(db,w)) throw new ApiError(404,'NOT_FOUND','Workspace is unavailable.');
  const workspace=await ownedWorkspace(db,w,actor);
  const {records,bytes}=await exportTables(db,w,workspace.name,false,actor);
  const documents=await rows<{id:string;media_type:string;stored:boolean}>(db,
    'select id,media_type,stored from documents where workspace_id=$1 order by id',[w]);
  const originals=[];
  let size=bytes;
  for(const document of documents) {
    const staged=document.stored?null:await first<{data:Buffer|null}>(db,
      "select coalesce(upload_bytes,convert_to(body,'UTF8')) data from documents where workspace_id=$1 and id=$2",[w,document.id]);
    const data=Buffer.from(document.stored?await loadDocument(w,document.id):staged?.data??Buffer.alloc(0));
    size+=Math.ceil(data.length/3)*4;
    if(size>maxExportBytes) throw new ApiError(413,'EXPORT_LIMIT','The workspace exceeds the in-app export limit.');
    originals.push({id:document.id,mediaType:document.media_type,base64:data.toString('base64')});
  }
  const members=await rows(db,'select m.user_id,m.role,p.name,p.email from memberships m join profiles p on p.id=m.user_id where m.workspace_id=$1',[w]);
  await db.query("insert into audit(workspace_id,actor_id,action,entity_id) values($1,$2,'Workspace data exported',$1)",[w,actor]);
  return {generatedAt:new Date(),workspace,members,records,originals};
}
async function ownedWorkspace(db:PoolClient,w:string,actor:string) {
  const row=required(await first<{id:string;name:string;timezone:string;deleting_at:Date|null;role:string}>(db,`
    select w.id,w.name,w.timezone,w.deleting_at,m.role from workspaces w join memberships m on m.workspace_id=w.id
    where w.id=$1 and m.user_id=$2`,[w,actor]),'Workspace is unavailable.');
  if(row.role!=='owner') throw new ApiError(403,'FORBIDDEN','Only workspace owners can perform this action.');
  return row;
}

export async function requestWorkspaceErasure(db:PoolClient,w:string,actor:string,confirmation:string) {
  await lockIdentity(db,actor);
  await lockWorkspace(db,w,true);
  const existing=await first<{state:string;requester:string}>(db,'select state,requester from workspace_erasure where workspace_id=$1',[w]);
  if(existing?.state==='Complete'&&existing.requester===actor) return {state:existing.state};
  const workspace=await ownedWorkspace(db,w,actor);
  if(confirmation!==workspace.name) invalid('Enter the exact workspace name.');
  if(await first(db,'select 1 from google_tokens where workspace_id=$1',[w])) {
    conflict('Disconnect the workspace Google account and finish revocation before deleting the workspace.');
  }
  await db.query('update workspaces set deleting_at=coalesce(deleting_at,now()) where id=$1',[w]);
  await db.query(`insert into workspace_erasure(workspace_id,requester) values($1,$2)
    on conflict(workspace_id) do update set state='Queued',attempts=0,next_at=now(),error=null
    where workspace_erasure.state='Failed'`,[w,actor]);
  return {state:existing?.state==='Retrying'?'Retrying':'Queued'};
}

export async function eraseWorkspaceStep(db:PoolClient) {
  const candidate=await first<{workspace_id:string}>(db,`select workspace_id from workspace_erasure
    where state in ('Queued','Retrying') and next_at<=now() order by next_at limit 1`);
  if(!candidate) return;
  const w=candidate.workspace_id;
  await lockWorkspace(db,w,true);
  const job=await first<{attempts:number}>(db,`select attempts from workspace_erasure where workspace_id=$1
    and state in ('Queued','Retrying') and next_at<=now() for update`,[w]);
  if(!job) return;
  const current=await first(db,'select 1 from workspaces where id=$1 and deleting_at is not null',[w]);
  if(!current) conflict('The workspace deletion marker is unavailable.');
  const document=await first<{id:string;stored:boolean;content_hash:string|null}>(db,
    'select id,stored,content_hash from documents where workspace_id=$1 order by id limit 1 for update',[w]);
  await db.query('savepoint workspace_erase_step');
  try {
    if(document) {
      if(document.stored||document.content_hash) await removeDocument(w,document.id);
      await db.query('delete from documents where workspace_id=$1 and id=$2',[w,document.id]);
      await db.query("update workspace_erasure set state='Queued',attempts=0,error=null where workspace_id=$1",[w]);
    } else {
      // Read Storage metadata here and remove the bytes through the Storage API.
      const orphan=await first<{id:string}>(db,`select split_part(name,'/',2) id from storage.objects
        where bucket_id='leadforge-knowledge' and name like $1||'/%'
          and name ~ '^[a-f0-9-]{36}/[a-f0-9-]{36}$' limit 1`,[w]);
      if(orphan) {
        await removeDocument(w,orphan.id);
        await db.query("update workspace_erasure set state='Queued',attempts=0,error=null where workspace_id=$1",[w]);
        return;
      }
      await db.query('delete from workspaces where id=$1 and deleting_at is not null',[w]);
      await db.query("update workspace_erasure set state='Complete',completed_at=now(),error=null where workspace_id=$1",[w]);
    }
  } catch {
    await db.query('rollback to savepoint workspace_erase_step');
    const tries=job.attempts+1;
    await db.query(`update workspace_erasure set state=$2,attempts=$3,next_at=now()+($4::int*interval '1 second'),
      error='Workspace cleanup could not finish. Retry after checking local services.' where workspace_id=$1`,
      [w,tries>=5?'Failed':'Retrying',tries,10*2**(tries-1)]);
  }
}

export async function eraseAccount(db:PoolClient,user:User,confirmation:string) {
  if(!user.email||confirmation.toLowerCase()!==user.email.toLowerCase()) invalid('Enter the email for the signed-in account.');
  const actor=user.id;
  await lockIdentity(db,actor,true);
  const memberships=await rows<{workspace_id:string}>(db,`select distinct workspace_id from (
    select workspace_id from memberships where user_id=$1
    union select id from workspaces where created_by=$1
    union select workspace_id from leads where owner_id=$1
    union select workspace_id from tasks where owner_id=$1) refs order by workspace_id`,[actor]);
  for(const {workspace_id:w} of memberships) await lockWorkspace(db,w,true);
  if(await first(db,`select 1 from google_connections c join google_tokens t using(workspace_id) where c.actor_id=$1`,[actor])) {
    conflict('Disconnect Google accounts connected by this account before deleting it.');
  }
  const teams=await rows<{id:string;successor:string|null}>(db,`select w.id,(select user_id from memberships
    where workspace_id=w.id and role='owner' and user_id<>$1 order by user_id limit 1) successor
    from workspaces w where id=any($2::uuid[])`,[actor,memberships.map(item=>item.workspace_id)]);
  if(teams.some(team=>!team.successor)) conflict('Transfer ownership to another owner or finish deleting the workspace before deleting the account.');
  for(const team of teams) {
    const params=[team.id,actor,team.successor];
    for(const table of ['leads','deals','tasks','drafts']) await db.query(`update ${table} set owner_id=$3 where workspace_id=$1 and owner_id=$2`,params);
    await db.query('update workspaces set created_by=$3 where id=$1 and created_by=$2',params);
  }
  await db.query("update jobs set state='failed',error='The requesting account was deleted.',updated_at=now() where actor_id=$1 and state in ('queued','running')",[actor]);
  await db.query(`with blocked as (
    update google_jobs set state='Blocked',lease=null,lease_until=null,finished_at=now(),error='The requesting account was deleted.'
    where actor_id=$1 and state in ('Queued','Running') returning workspace_id,meeting_id
  ) update google_meetings m set state='Blocked',error='The requesting account was deleted.'
    from blocked b where (m.workspace_id,m.id)=(b.workspace_id,b.meeting_id) and m.state='Queued'`,[actor]);
  await db.query(`update documents set state='Failed',error='The uploader account was deleted. A manager can reindex the document.',
    claim_id=null,lease_until=null where uploader_id=$1 and state in ('Queued','Processing')`,[actor]);
  for(const [table,column] of [['assistant_turns','actor_id'],['notifications','user_id'],['idempotency','actor_id'],
    ['google_oauth_states','actor_id'],['memberships','user_id'],['workspace_erasure','requester']]) {
    // Keep active deletion requests through completion even when their requester leaves.
    const done=table==='workspace_erasure'?" and state='Complete'":'';
    await db.query(`delete from ${table} where ${column}=$1${done}`,[actor]);
  }
  await db.query('delete from invitations where email=lower($1)',[user.email]);
  await db.query("update audit set details=details-'email' where action='Invitation created' and lower(details->>'email')=lower($1)",[user.email]);
  await db.query("update profiles set name='Former member',email='erased-'||id||'@invalid.example',erased_at=now() where id=$1",[actor]);
  await db.query('delete from auth.users where id=$1',[actor]);
  return {state:'Complete'};
}
