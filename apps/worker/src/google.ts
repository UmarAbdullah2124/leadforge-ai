import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { meetingDetails,type GoogleCapability,type GoogleJobStatus,type GoogleMeeting,type GoogleWorkState,type Role } from '@leadforge/shared';
import { first,localDate,transaction } from '../../api/src/db';
import { ApiError,audit,conflict,invalid,required } from '../../api/src/domain';
import { enqueueGoogle,googleAccess,googleConnection,type ConnectionRow } from '../../api/src/google/access';
import { proveMeetingRecord } from '../../api/src/google/inbox';
import { decryptGoogleSecret,getCalendarEvent,gmailList,gmailMessageIdentifier,gmailMime,gmailSentReceipt,googleConfig,GoogleError,
  liveInvites,liveOutreach,revokeGoogleToken,sendGmail,writeCalendarEvent } from '../../api/src/google/provider';
import { approvedDelivery } from '../../api/src/services/delivery';
import { fetchGmailPage,importGmailPage } from './gmail-sync';
import { workingWorkspace } from '../../api/src/services/lifecycle';

interface Job {
  workspace_id:string;id:string;actor_id:string;generation:number;kind:GoogleJobStatus['kind'];version_id:string|null;
  meeting_id:string|null;payload:Record<string,unknown>;attempts:number;lease:string;
}
type Meeting=GoogleMeeting&{subject_id:string;operation:'create'|'update'|'cancel'};
type Delivery={id:string;lead_id:string;recipient:string;subject:string;body:string};
const uncertainSend='Gmail may have accepted this message. Check its status before taking further action.';
const uncertainMeeting='Google may have saved the change. Retry checks the event without repeating invitations.';
const exactReview=z.strictObject({recipient:z.email(),subject:z.string().min(1).max(300),version:z.number().int().positive(),
  confirmed:z.literal(true),liveConfirmed:z.literal(true)});
const meetingWork=z.object({version:z.number().int().positive(),reconcileOnly:z.boolean().default(false)});

async function claim() {
  return transaction(async db=>{
    await db.query(`with expired as (select workspace_id,id from google_jobs where state='Running' and lease_until<now()
      order by lease_until limit 30 for update skip locked)
      update google_jobs j set state=case when kind='send' then 'Unknown' when attempts>=4 then 'Failed' else 'Queued' end,
      error=case when kind='send' then $1 else 'Worker stopped before completing this attempt.' end,
      finished_at=case when kind='send' or attempts>=4 then now() end,lease=null,lease_until=null
      from expired e where (j.workspace_id,j.id)=(e.workspace_id,e.id)`,[uncertainSend]);
    // Keep stopped meeting operations visible and eligible for a manual check.
    await db.query(`update google_meetings m set state='Unknown',error=$1 from google_jobs j
      where (j.workspace_id,j.meeting_id)=(m.workspace_id,m.id) and m.state='Queued' and j.state='Failed'
        and j.error='Worker stopped before completing this attempt.' and m.version::text=j.payload->>'version'
        and not exists(select 1 from google_jobs pending where pending.workspace_id=m.workspace_id and pending.meeting_id=m.id
          and pending.state in ('Queued','Running'))`,[uncertainMeeting]);
    return first<Job>(db,`with next as (select workspace_id,id from google_jobs where state='Queued' and next_at<=now()
      order by next_at,id limit 1 for update skip locked)
      update google_jobs j set state='Running',attempts=attempts+1,lease=$1,lease_until=now()+interval '2 minutes',error=null
      from next where (j.workspace_id,j.id)=(next.workspace_id,next.id) returning j.*`,[randomUUID()]);
  });
}

async function ownsJob(db:PoolClient,job:Job) {
  if(!await workingWorkspace(db,job.workspace_id)) return;
  return first(db,"select id from google_jobs where workspace_id=$1 and id=$2 and lease=$3 and state='Running' for update",
    [job.workspace_id,job.id,job.lease]);
}

async function actor(db:PoolClient,job:Job) {
  const {workspace_id:w,actor_id:user}=job;
  const member=await first<{role:Role}>(db,`select role from memberships where workspace_id=$1 and user_id=$2 and role in ('owner','manager') for share`,[w,user]);
  if(!member) throw new ApiError(403,'GOOGLE_ACTOR','The user who requested this operation lost access.');
  const workspace=required(await first<{timezone:string}>(db,'select timezone from workspaces where id=$1',[w]));
  return {db,w,actor:user,role:member.role,date:localDate(workspace.timezone)};
}

function credentials(db:PoolClient,job:Job,capability:GoogleCapability) {
  return googleConnection(db,job.workspace_id,capability,job.generation,true);
}

async function complete(db:PoolClient,job:Job,result:object) {
  await db.query(`update google_jobs set state='Complete',result=$4,error=null,finished_at=now(),lease=null,lease_until=null
    where workspace_id=$1 and id=$2 and lease=$3`,[job.workspace_id,job.id,job.lease,result]);
}

async function sync(job:Job,label:string) {
  const grant=await transaction(async db=>{
    if(!await workingWorkspace(db,job.workspace_id)) return;
    const connection=await credentials(db,job,'gmail_read');
    return {connection,token:await googleAccess(db,connection)};
  });
  if(!grant) return;
  const page=await fetchGmailPage(grant.token,grant.connection,label,job.payload);
  await transaction(async db=>{
    if(!await ownsJob(db,job)) return;
    const imported=await importGmailPage(db,grant.connection,page.messages)+(typeof job.payload.imported==='number'?job.payload.imported:0);
    const skipped=page.skipped+(typeof job.payload.skipped==='number'?job.payload.skipped:0);
    if(page.next) {
      await db.query(`update google_jobs set state='Queued',payload=$4,lease=null,lease_until=null,attempts=0,next_at=now()
        where workspace_id=$1 and id=$2 and lease=$3`,[job.workspace_id,job.id,job.lease,{...page.next,imported,skipped}]);
      return;
    }
    await db.query(`update google_connections set history_id=$2,last_sync_at=now(),next_sync_at=now()+interval '15 minutes',error=null
      where workspace_id=$1 and generation=$3`,[job.workspace_id,page.latest,job.generation]);
    await complete(db,job,{imported,skipped});
  });
}

async function recordSend(db:PoolClient,job:Job,connection:ConnectionRow,draft:Delivery,receipt:{id:string;threadId:string;timestamp?:Date}) {
  const existing=await first<{id:string}>(db,`select a.id from gmail_messages m join activities a
    on (a.workspace_id,a.id)=(m.workspace_id,m.activity_id) where m.workspace_id=$1 and m.subject_id=$2 and m.provider_id=$3 and a.lead_id=$4`,
    [job.workspace_id,connection.subject,receipt.id,draft.lead_id]);
  const result=existing||required(await first<{id:string}>(db,`insert into activities(workspace_id,lead_id,title,body,source,source_ref,date,actor_id,direction,occurred_at)
    select $1,$2,$3,$4,'Gmail delivery',$5,($7::timestamptz at time zone timezone)::date,$6,'Outgoing',$7
    from workspaces where id=$1 returning id`,[job.workspace_id,draft.lead_id,draft.subject,draft.body,receipt.id,job.actor_id,receipt.timestamp||new Date()]));
  await audit(db,job.workspace_id,job.actor_id,'Email delivered via Gmail',draft.id,{messageId:receipt.id,attemptId:job.id});
  return {messageId:receipt.id,threadId:receipt.threadId,subjectId:connection.subject,activityId:result.id};
}

async function send(db:PoolClient,job:Job,markMutation:()=>void) {
  const ctx=await actor(db,job);
  if(!liveOutreach()) invalid('Live Gmail delivery is disabled.');
  const input=exactReview.parse(job.payload);
  const conn=await credentials(db,job,'gmail_send');
  const token=await googleAccess(db,conn);
  const {draft}=await approvedDelivery(ctx,required(job.version_id),input);
  const raw=gmailMime(conn.email,draft.recipient,draft.subject,draft.body,gmailMessageIdentifier(draft.id));
  markMutation();
  const receipt=await sendGmail(token,raw);
  await complete(db,job,await recordSend(db,job,conn,draft,receipt));
}

async function reconcile(db:PoolClient,job:Job) {
  await actor(db,job);
  const conn=await credentials(db,job,'gmail_read');
  const original=required(await first<Job&{state:GoogleWorkState}>(db,`select * from google_jobs where workspace_id=$1 and id=$2
    and generation=$3 and version_id=$4 and kind='send' for update`,[job.workspace_id,z.uuid().parse(job.payload.sendId),job.generation,job.version_id]));
  if(original.state!=='Unknown') conflict('This send no longer needs reconciliation.');
  const token=await googleAccess(db,conn);
  const identifier=gmailMessageIdentifier(required(job.version_id));
  const found=await gmailList(token,new URLSearchParams({q:'in:sent rfc822msgid:'+identifier,maxResults:'2'}));
  if(found.messages.length!==1||found.nextPageToken) {
    throw new GoogleError(422,'reconciliation','Gmail could not uniquely verify this send. The original attempt remains uncertain.');
  }
  const draft=required(await first<Delivery>(db,`select v.id,d.lead_id,v.recipient,v.subject,v.body from draft_versions v
    join drafts d on (d.workspace_id,d.id)=(v.workspace_id,v.draft_id) where v.workspace_id=$1 and v.id=$2`,[job.workspace_id,job.version_id]));
  const receipt=await gmailSentReceipt(token,found.messages[0].id,identifier);
  const result=await recordSend(db,original,conn,draft,receipt);
  await db.query("update google_jobs set state='Complete',error=null,finished_at=now(),result=$3 where workspace_id=$1 and id=$2",
    [job.workspace_id,original.id,result]);
  await complete(db,job,result);
}

async function meeting(db:PoolClient,job:Job,markMutation:(invitations:boolean)=>void) {
  await actor(db,job);
  const conn=await credentials(db,job,'calendar');
  const current=required(await first<Meeting>(db,'select * from google_meetings where workspace_id=$1 and id=$2 for update',
    [job.workspace_id,job.meeting_id]));
  const work=meetingWork.parse(job.payload);
  if(current.subject_id!==conn.subject||current.version!==work.version||current.state!=='Queued') conflict('The Google account or meeting version changed.');
  required(await proveMeetingRecord(db,job.workspace_id,current.target_kind,current.target_id),'The linked CRM record is unavailable.');
  const details=meetingDetails.parse(current.details);
  const token=await googleAccess(db,conn);
  const existing=await getCalendarEvent(token,current.provider_event_id);
  const gone=!existing||existing.status==='cancelled';
  const metadata=existing?.extendedProperties?.private;
  if(!gone&&metadata?.leadforgeId!==current.id) conflict('The provider event no longer matches the LeadForge meeting.');
  const done=current.operation==='cancel'?gone:!gone&&metadata?.leadforgeVersion===String(current.version);
  if(!done) {
    if(current.operation==='update'&&gone) conflict('The meeting was removed in Google Calendar.');
    if(current.operation==='create'&&existing) conflict('The Google event ID is already in use.');
    if(existing&&!existing.etag) conflict('Google did not return the meeting version. Retry after refreshing.');
    const invitations=details.attendees.length>0||!!existing?.attendees?.length;
    if(work.reconcileOnly||(job.attempts>1&&(details.invitationsConfirmed||invitations))) {
      throw new GoogleError(409,'uncertain_meeting',uncertainMeeting);
    }
    if(invitations&&(!liveInvites()||!details.invitationsConfirmed)) invalid('Live invitations require explicit confirmation for this operation.');
    markMutation(invitations);
    await writeCalendarEvent(token,current.provider_event_id,current.id,current.version,details,current.operation,invitations,existing?.etag);
  }
  await db.query('update google_meetings set state=$3,error=null where workspace_id=$1 and id=$2',
    [job.workspace_id,current.id,current.operation==='cancel'?'Cancelled':'Active']);
  await audit(db,job.workspace_id,job.actor_id,'Google Calendar operation completed',current.id,{operation:current.operation,eventId:current.provider_event_id});
  await complete(db,job,{eventId:current.provider_event_id});
}

async function revoke(db:PoolClient,job:Job) {
  const conn=required(await first<ConnectionRow>(db,'select * from google_connections where workspace_id=$1 for update',[job.workspace_id]));
  if(conn.generation!==job.generation||conn.state!=='Disconnecting') conflict('This disconnection request is no longer current.');
  const token=await first<{refresh_cipher:string}>(db,'select refresh_cipher from google_tokens where workspace_id=$1',[job.workspace_id]);
  if(token) await revokeGoogleToken(decryptGoogleSecret(token.refresh_cipher,job.workspace_id,conn.subject+':refresh'));
  await db.query('delete from google_tokens where workspace_id=$1',[job.workspace_id]);
  await db.query("update google_connections set state='Disconnected',error=null where workspace_id=$1",[job.workspace_id]);
  await audit(db,job.workspace_id,job.actor_id,'Google account disconnected',null);
  await complete(db,job,{});
}

async function failure(job:Job,error:unknown,mutation:boolean,invitations:boolean) {
  const provider=error instanceof GoogleError?error:undefined;
  const authExpired=provider?.invalidGrant||error instanceof ApiError&&error.code==='GOOGLE_SCOPE';
  const unknown=provider?.reason==='uncertain_meeting'||mutation&&(!provider||provider.uncertain)&&(job.kind==='send'||invitations);
  const canRetry=!unknown&&job.kind!=='send'&&job.attempts<4&&(provider?.uncertain||provider?.status===401&&job.attempts===1||
    job.kind==='meeting'&&provider?.status===412&&!invitations);
  const state:GoogleWorkState=unknown?'Unknown':canRetry?'Queued':error instanceof ApiError?'Blocked':'Failed';
  const message=unknown?(job.kind==='send'?uncertainSend:uncertainMeeting):error instanceof GoogleError||error instanceof ApiError?
    error.message:'Google processing failed locally. Review the operation before retrying.';
  await transaction(async db=>{
    if(!await ownsJob(db,job)) return;
    if(provider?.status===401) await db.query(`update google_tokens t set expires_at=now() from google_connections c
      where c.workspace_id=$1 and c.generation=$2 and t.workspace_id=c.workspace_id`,[job.workspace_id,job.generation]);
    if(job.kind==='sync'||job.kind==='revoke'||authExpired) {
      await db.query(`update google_connections set error=$3,next_sync_at=now()+interval '15 minutes',
        state=case when $4 and state='Connected' then 'Reconnect required' else state end where workspace_id=$1 and generation=$2`,
        [job.workspace_id,job.generation,message,!!authExpired]);
    }
    if(job.kind==='meeting'&&state!=='Queued') await db.query(`update google_meetings set state=$4,error=$5
      where workspace_id=$1 and id=$2 and version::text=$3`,[job.workspace_id,job.meeting_id,String(job.payload.version),state,message]);
    await db.query(`update google_jobs set state=$4,error=$5,lease=null,lease_until=null,
      next_at=now()+($6::int*interval '1 second'),finished_at=case when $4='Queued' then null else now() end
      where workspace_id=$1 and id=$2 and lease=$3`,[job.workspace_id,job.id,job.lease,state,message,5*2**(job.attempts-1)]);
  });
}

export async function processGoogleJob() {
  const config=googleConfig();
  if(!config) return false;
  const job=await claim();
  if(!job) return false;
  let mutation=false,invitations=false;
  try {
    if(job.kind==='sync') await sync(job,config.label);
    else await transaction(async db=>{
      if(!await ownsJob(db,job)) return;
      if(job.kind==='send') return send(db,job,()=>{mutation=true;});
      if(job.kind==='meeting') return meeting(db,job,notify=>{mutation=true;invitations=notify;});
      if(job.kind==='reconcile') return reconcile(db,job);
      await revoke(db,job);
    });
  } catch(error) {await failure(job,error,mutation,invitations);}
  return true;
}

export async function scheduleGoogleSync() {
  if(!googleConfig()) return;
  await transaction(async db=>{
    const conn=await first<ConnectionRow>(db,`select c.* from google_connections c join memberships m
      on m.workspace_id=c.workspace_id and m.user_id=c.actor_id and m.role='owner'
      where c.state='Connected' and 'gmail_read'=any(c.capabilities) and c.next_sync_at<=now()
        and not exists(select 1 from google_jobs j where j.workspace_id=c.workspace_id and j.kind='sync' and j.state in ('Queued','Running'))
      order by c.next_sync_at limit 1 for update of c skip locked`);
    if(!conn) return;
    await enqueueGoogle(db,conn,conn.actor_id,'sync');
    await db.query("update google_connections set next_sync_at=now()+interval '15 minutes' where workspace_id=$1",[conn.workspace_id]);
  });
}
