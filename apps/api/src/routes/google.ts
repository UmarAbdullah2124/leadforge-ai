import { randomBytes,randomUUID } from 'node:crypto';
import type { Router } from 'express';
import { z } from 'zod';
import { googleCapabilities,id,line,meetingDetails,meetingRecordTypes,type GoogleCapability,type GoogleMeeting } from '@leadforge/shared';
import { first,rows } from '../db';
import { audit,conflict,invalid,requestOnce,required } from '../domain';
import { owner,param,requestKey,staff,type Scoped } from '../http';
import { approvedDelivery } from '../services/delivery';
import { enqueueGoogle,googleConnection,type ConnectionRow } from '../google/access';
import { linkGmailMessages,proveMeetingRecord } from '../google/inbox';
import { configuredGoogle,decryptGoogleSecret,encryptGoogleSecret,exchangeGoogleCode,googleAccount,googleAuthorization,
  googleConfig,liveInvites,liveOutreach,oauthHash,scopes,GoogleError } from '../google/provider';

const nonce=z.string().regex(/^[a-zA-Z0-9_-]{43}$/);
const oauthCode=z.string().min(1).max(2048).regex(/^[^\s\x00-\x1f]+$/);
const choices=z.array(z.enum(googleCapabilities)).min(1).max(3).transform(items=>[...new Set(items)]);
const oauthResult=z.strictObject({state:nonce,code:oauthCode.optional(),denied:z.literal(true).optional()})
  .refine(data=>!!data.code!==!!data.denied,'The Google callback is incomplete.');
const liveSend=z.strictObject({recipient:z.email(),subject:line,version:z.number().int().positive(),confirmed:z.literal(true),liveConfirmed:z.literal(true)});

export function googleCallback(router:Router) {
  router.get('/integrations/google/callback',(req,res)=>{
    const config=configuredGoogle();
    const state=nonce.parse(req.query.state);
    const params=new URLSearchParams({googleState:state});
    if(typeof req.query.error==='string'&&req.query.code===undefined) params.set('googleDenied','1');
    else params.set('googleCode',oauthCode.parse(req.query.code));
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Cache-Control','no-store');
    res.redirect(303,config.appOrigin+'/automations#'+params);
  });
}

export function googleRoutes(router:Router,scope:Scoped) {
  router.get('/integrations/google',scope(async({db,w,role})=>{
    const config=googleConfig();
    const connection=role==='representative'?null:await first(db,`select email,capabilities,state,last_sync_at,analyze_incoming,error
      from google_connections where workspace_id=$1`,[w]);
    const history=role==='representative'?[]:await rows(db,`select id,kind,state,attempts,error,created_at,finished_at,result
      from google_jobs where workspace_id=$1 order by created_at desc,id desc limit 25`,[w]);
    return {configured:!!config,liveOutreach:liveOutreach()&&role!=='representative',liveInvites:liveInvites()&&role!=='representative',
      label:config?.label||'LeadForge',connection:connection??null,history};
  }));
  router.post('/integrations/google/connect',scope(async({db,w,actor,role,req})=>{
    owner(role);configuredGoogle();
    const {capabilities}=z.strictObject({capabilities:choices}).parse(req.body);
    const conn=await first<{state:string}>(db,'select state from google_connections where workspace_id=$1',[w]);
    if(conn&&conn.state!=='Disconnected') conflict('Disconnect the current Google account before connecting again.');
    const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url');
    const hash=oauthHash(state);
    await db.query(`insert into google_oauth_states(workspace_id,hash,actor_id,verifier,capabilities,expires_at)
      values($1,$2,$3,$4,$5,now()+interval '10 minutes')`,[w,hash,actor,encryptGoogleSecret(verifier,w,hash),capabilities]);
    return {url:googleAuthorization(state,verifier,capabilities)};
  }));
  router.post('/integrations/google/finish',scope(async({db,w,actor,role,req})=>{
    owner(role);configuredGoogle();
    const {state,code,denied}=oauthResult.parse(req.body);
    const hash=oauthHash(state);
    const pending=required(await first<{verifier:string;capabilities:GoogleCapability[]}>(db,`update google_oauth_states set consumed_at=now()
      where workspace_id=$1 and actor_id=$2 and hash=$3 and consumed_at is null and expires_at>now()
      returning verifier,capabilities`,[w,actor,hash]),'This Google connection request expired or belongs to another workspace or user. Start again.');
    if(denied) return {connected:false,error:'Google access was declined. Start a new connection to grant access.'};
    try {
      const token=await exchangeGoogleCode(code!,decryptGoogleSecret(pending.verifier,w,hash));
      if(!token.refresh_token) return {connected:false,error:'Google did not issue offline credentials. Revoke the app grant in Google and reconnect.'};
      if(!pending.capabilities.every(capability=>token.scope?.split(' ').includes(scopes[capability]))) {
        return {connected:false,error:'Grant the requested Google permissions or choose fewer capabilities.'};
      }
      const account=await googleAccount(token.access_token);
      await db.query('savepoint google_grant');
      try {
        await db.query('select save_google_grant($1,$2,$3,$4,$5,$6,$7)',[w,account.sub,account.email.toLowerCase(),pending.capabilities,
          encryptGoogleSecret(token.refresh_token,w,account.sub+':refresh'),encryptGoogleSecret(token.access_token,w,account.sub+':access'),
          new Date(Date.now()+token.expires_in*1000)]);
      } catch(error) {
        await db.query('rollback to savepoint google_grant');
        if((error as {code?:string}).code==='23514') return {connected:false,error:'Disconnect the existing Google account before connecting again.'};
        if((error as {code?:string}).code==='23505') return {connected:false,error:'This Google account is connected to another workspace. Choose a different account.'};
        throw error;
      }
      await db.query('release savepoint google_grant');
      await audit(db,w,actor,'Google account connected',null,{capabilities:pending.capabilities});
      return {connected:true};
    } catch(error) {
      return {connected:false,error:error instanceof GoogleError?error.message:'Google could not finish the connection. Check the OAuth settings and start again.'};
    }
  }));
  router.patch('/integrations/google/settings',scope(async({db,w,role,req})=>{
    owner(role);
    const {analyzeIncoming}=z.strictObject({analyzeIncoming:z.boolean()}).parse(req.body);
    await googleConnection(db,w,'gmail_read');
    await db.query('update google_connections set analyze_incoming=$2 where workspace_id=$1 and state=\'Connected\'',[w,analyzeIncoming]);
    return {analyzeIncoming};
  }));
  router.post('/integrations/google/sync',scope(async({db,w,role,actor})=>{
    owner(role);configuredGoogle();
    const connection=await googleConnection(db,w,'gmail_read',undefined,true);
    return await enqueueGoogle(db,connection,actor,'sync')||required(await first(db,`select id,state from google_jobs
      where workspace_id=$1 and kind='sync' and state in ('Queued','Running')`,[w]));
  },202));
  router.post('/integrations/google/disconnect',scope(async({db,w,role,actor})=>{
    owner(role);configuredGoogle();
    const conn=required(await first<ConnectionRow>(db,'select * from google_connections where workspace_id=$1 for update',[w]));
    if(conn.state==='Disconnected') return {state:conn.state};
    if(conn.state!=='Disconnecting') {
      conn.generation++;
      await db.query("update google_connections set state='Disconnecting',generation=$2,error=null where workspace_id=$1",[w,conn.generation]);
      await audit(db,w,actor,'Google disconnection requested',null);
    }
    const existing=await first(db,"select id from google_jobs where workspace_id=$1 and kind='revoke' and state in ('Queued','Running')",[w]);
    if(!existing) await enqueueGoogle(db,conn,actor,'revoke');
    return {state:'Disconnecting'};
  },202));
  router.get('/gmail/threads',scope(({db,w,role})=>{
    staff(role);
    return rows(db,`select t.id,t.title,t.last_message_at,t.provider_thread_id,t.lead_id,c.name contact
      from gmail_threads t left join leads l on (l.workspace_id,l.id)=(t.workspace_id,t.lead_id)
      left join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id)
      where t.workspace_id=$1 order by t.last_message_at desc,t.id limit 100`,[w]);
  }));
  router.get('/gmail/threads/:id',scope(async({db,w,role,req})=>{
    staff(role);
    const thread=required(await first<{id:string}>(db,'select id,title,last_message_at,provider_thread_id,lead_id from gmail_threads where workspace_id=$1 and id=$2',[w,param(req)]));
    const messages=await rows(db,`select provider_id,title,sender,recipients,body,direction,occurred_at from gmail_messages
      where workspace_id=$1 and thread_id=$2 order by occurred_at desc,provider_id limit 50`,[w,thread.id]);
    return {...thread,messages:messages.reverse()};
  }));
  router.post('/gmail/threads/:id/link',scope(async c=>{
    staff(c.role);
    const {leadId}=z.strictObject({leadId:id}).parse(c.req.body);
    const thread=required(await first<{id:string;lead_id:string|null;subject_id:string}>(c.db,
      'select id,lead_id,subject_id from gmail_threads where workspace_id=$1 and id=$2 for update',[c.w,param(c.req)]));
    if(thread.lead_id&&thread.lead_id!==leadId) conflict('This conversation is already linked.');
    if(!thread.lead_id) {
      required(await proveMeetingRecord(c.db,c.w,'lead',leadId),'Choose an active lead in this workspace.');
      const settings=await first<{analyze_incoming:boolean}>(c.db,`select analyze_incoming from google_connections
        where workspace_id=$1 and subject=$2 and state='Connected' and 'gmail_read'=any(capabilities)`,[c.w,thread.subject_id]);
      await c.db.query('update gmail_threads set lead_id=$3,manually_linked=true where workspace_id=$1 and id=$2',[c.w,thread.id,leadId]);
      await linkGmailMessages(c,thread.id,leadId,!!settings?.analyze_incoming,true);
      await audit(c.db,c.w,c.actor,'Gmail conversation linked',thread.id,{leadId});
    }
    return {id:thread.id,leadId};
  }));
  router.post('/actions/:id/gmail-deliver',scope(async c=>{
    staff(c.role);
    if(!liveOutreach()) invalid('Live Gmail delivery is disabled. Simulated delivery is available.');
    const input=liveSend.parse(c.req.body);
    const draftId=param(c.req);
    const existing=await first(c.db,"select id,state from google_jobs where workspace_id=$1 and kind='send' and version_id=$2",[c.w,draftId]);
    if(existing) return existing;
    const connection=await googleConnection(c.db,c.w,'gmail_send');
    await approvedDelivery(c,draftId,input);
    const job=await enqueueGoogle(c.db,connection,c.actor,'send',{versionId:draftId,payload:input});
    if(job) {
      await audit(c.db,c.w,c.actor,'Gmail delivery requested',draftId,{attemptId:job.id});
      return job;
    }
    return required(await first(c.db,"select id,state from google_jobs where workspace_id=$1 and kind='send' and version_id=$2",[c.w,draftId]));
  },202));
  router.get('/actions/:id/gmail-status',scope(async c=>{
    staff(c.role);
    return await first(c.db,`select id,kind,state,attempts,error,created_at,finished_at,result from google_jobs
      where workspace_id=$1 and version_id=$2 and kind='send'`,[c.w,param(c.req)])||null;
  }));
  router.post('/actions/:id/gmail-reconcile',scope(async c=>{
    staff(c.role);configuredGoogle();
    const versionId=param(c.req);
    const conn=await googleConnection(c.db,c.w,'gmail_read');
    const attempt=required(await first<{id:string;generation:number;state:string}>(c.db,
      "select id,generation,state from google_jobs where workspace_id=$1 and version_id=$2 and kind='send'",[c.w,versionId]));
    if(attempt.state!=='Unknown'||attempt.generation!==conn.generation) conflict('Only an uncertain send from the current account can be checked.');
    return await enqueueGoogle(c.db,conn,c.actor,'reconcile',{versionId,payload:{sendId:attempt.id}})||required(await first(c.db,
      "select id,state from google_jobs where workspace_id=$1 and kind='reconcile' and version_id=$2 and state in ('Queued','Running')",[c.w,versionId]));
  },202));

  router.get('/google/meetings',scope(async({db,w,role})=>{
    staff(role);
    return rows(db,`select id,target_kind,target_id,provider_event_id,version,details,state,error
      from google_meetings where workspace_id=$1 order by details->>'start' desc,id limit 100`,[w]);
  }));
  router.post('/google/meetings',scope(async c=>{
    staff(c.role);configuredGoogle();
    const body=z.strictObject({targetKind:z.enum(meetingRecordTypes),targetId:id,details:meetingDetails}).parse(c.req.body);
    verifyInvites(body.details.attendees.length>0,body.details.invitationsConfirmed);
    return requestOnce(c.db,c.w,c.actor,'google:meeting',requestKey(c.req),body,async()=>{
      const conn=await googleConnection(c.db,c.w,'calendar');
      required(await proveMeetingRecord(c.db,c.w,body.targetKind,body.targetId),'Choose an accessible CRM record.');
      const meetingId=randomUUID();
      await c.db.query(`insert into google_meetings(workspace_id,id,subject_id,provider_event_id,target_kind,target_id,details)
        values($1,$2,$3,$4,$5,$6,$7)`,[c.w,meetingId,conn.subject,meetingId.replaceAll('-',''),body.targetKind,body.targetId,body.details]);
      await enqueueGoogle(c.db,conn,c.actor,'meeting',{meetingId,payload:{version:1}});
      await audit(c.db,c.w,c.actor,'Calendar meeting requested',meetingId,{operation:'create'});
      return {id:meetingId,version:1};
    });
  },202));
  const changeMeeting=(operation:'update'|'cancel'|'retry')=>scope(async c=>{
    staff(c.role);configuredGoogle();
    const conn=await googleConnection(c.db,c.w,'calendar');
    const meetingId=param(c.req);
    const meeting=required(await first<GoogleMeeting&{subject_id:string;operation:'create'|'update'|'cancel'}>(c.db,
      'select * from google_meetings where workspace_id=$1 and id=$2 for update',[c.w,meetingId]));
    if(meeting.subject_id!==conn.subject) conflict('Reconnect the Google account that owns this event.');
    required(await proveMeetingRecord(c.db,c.w,meeting.target_kind,meeting.target_id),'The linked CRM record is unavailable.');
    const input=z.strictObject({version:z.number().int().positive(),confirmed:z.literal(true),details:meetingDetails.optional(),
      invitationsConfirmed:z.boolean().default(false)}).parse(c.req.body);
    if(input.version!==meeting.version) conflict('This meeting changed. Refresh it before submitting.');
    if(operation==='retry'?!['Failed','Unknown','Blocked'].includes(meeting.state):meeting.state!=='Active') conflict('This meeting is not ready for that operation.');
    const reconcileOnly=operation==='retry'&&meeting.state==='Unknown';
    const details=operation==='update'?meetingDetails.parse(input.details):reconcileOnly?meeting.details:
      {...meeting.details,invitationsConfirmed:input.invitationsConfirmed};
    const invitationsAuthorized=operation==='update'?details.invitationsConfirmed:input.invitationsConfirmed;
    if(!reconcileOnly) verifyInvites(meeting.details.attendees.length>0||details.attendees.length>0,invitationsAuthorized);
    const version=operation==='retry'?meeting.version:meeting.version+1;
    await c.db.query(`update google_meetings set state='Queued',error=null,operation=$3,details=$4,version=$5
      where workspace_id=$1 and id=$2`,[c.w,meetingId,operation==='retry'?meeting.operation:operation,details,version]);
    await enqueueGoogle(c.db,conn,c.actor,'meeting',{meetingId,payload:{version,reconcileOnly}});
    await audit(c.db,c.w,c.actor,'Calendar meeting requested',meetingId,{operation});
    return {id:meetingId,version};
  },202);
  router.patch('/google/meetings/:id',changeMeeting('update'));
  router.post('/google/meetings/:id/cancel',changeMeeting('cancel'));
  router.post('/google/meetings/:id/retry',changeMeeting('retry'));
}

function verifyInvites(hasAttendees:boolean,confirmed:boolean) {
  if(hasAttendees&&(!liveInvites()||!confirmed)) invalid('Live invitations must be enabled and explicitly confirmed for this operation.');
}
