import 'dotenv/config';
import { createHash,randomUUID } from 'node:crypto';
import { afterAll,afterEach,beforeAll,beforeEach,expect,it,vi } from 'vitest';
import supertest from 'supertest';
import type { GoogleCapability } from '@leadforge/shared';
import { createApp } from '../apps/api/src/http';
import { pool,transaction } from '../apps/api/src/db';
import { gmailMessageIdentifier,scopes } from '../apps/api/src/google/provider';
import { processGoogleJob,scheduleGoogleSync } from '../apps/worker/src/google';
import { removeFixtureWorkspace } from './fixtures';

const root='/api/v1',integration='/integrations/google';
const http=supertest(createApp());
const fallback=globalThis.fetch;
const workspaces:string[]=[];
const account='local-google-fixture@example.test';
const all:GoogleCapability[]=['gmail_read','gmail_send','calendar'];
interface Actor {id:string;bearer:string}
let owner:Actor,rep:Actor,other:Actor;
let calls:{url:URL;method:string;body:string;headers:Headers}[];
let google:(call:typeof calls[number])=>Response;
const output=(value:unknown,status=200)=>Response.json(value,{status});
const api=(w:string,method:'get'|'post'|'patch',path:string,person=owner)=>http[method](root+'/workspaces/'+w+path).set('Authorization',person.bearer);

async function login(email:string):Promise<Actor> {
  const res=await fallback((process.env.LOCAL_AUTH_URL||'http://127.0.0.1:55431')+'/token?grant_type=password',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email,password:process.env.DEMO_PASSWORD||'LeadForge-demo-2026!'}),
  });
  expect(res.ok).toBe(true);
  const data=await res.json();
  return {id:data.user.id,bearer:'Bearer '+data.access_token};
}
beforeAll(async()=>{
  [owner,rep,other]=await Promise.all([login('umar.demo@example.test'),login('noah.demo@example.test'),login('owner.second@example.test')]);
});
beforeEach(()=>{
  vi.stubEnv('GOOGLE_CLIENT_ID','fixture-client-id');
  vi.stubEnv('GOOGLE_CLIENT_SECRET','fixture-client-secret');
  vi.stubEnv('GOOGLE_TOKEN_KEY_BASE64',Buffer.alloc(32,12).toString('base64'));
  vi.stubEnv('GOOGLE_REDIRECT_URI','http://localhost:5173/api/v1/integrations/google/callback');
  vi.stubEnv('GOOGLE_GMAIL_LABEL','LeadForge');
  vi.stubEnv('GOOGLE_LIVE_OUTREACH','false');
  vi.stubEnv('GOOGLE_LIVE_INVITES','false');
  calls=[];
  google=call=>{throw new Error('Unexpected Google fixture request '+call.method+' '+call.url.pathname);};
  vi.stubGlobal('fetch',async(input:string|URL|Request,options?:RequestInit)=>{
    const url=new URL(input instanceof Request?input.url:input);
    if(!['gmail.googleapis.com','www.googleapis.com','openidconnect.googleapis.com','oauth2.googleapis.com','accounts.google.com'].includes(url.hostname)) {
      return fallback(input,options);
    }
    const call={url,method:options?.method||'GET',body:String(options?.body||''),headers:new Headers(options?.headers)};
    calls.push(call);
    return google(call);
  });
});
afterEach(async()=>{
  try {while(workspaces.length) await removeFixtureWorkspace(workspaces.pop()!);}
  finally {vi.unstubAllGlobals();vi.unstubAllEnvs();}
});
afterAll(async()=>{await pool.end();});

async function workspace(person=owner,withSecondary=false) {
  const {body}=await http.post(root+'/workspaces').set('Authorization',person.bearer).send({name:'QA API Google '+randomUUID()}).expect(201);
  const w=body.id as string;
  workspaces.push(w);
  if(withSecondary) {
    const {body:invite}=await api(w,'post','/invitations',person).send({email:'noah.demo@example.test',role:'representative'}).expect(201);
    await http.post(root+'/invitations/accept').set('Authorization',rep.bearer).send({token:invite.token}).expect(200);
  }
  return w;
}
async function connect(w:string,capabilities:GoogleCapability[]=all,person=owner,finish=true) {
  const {body}=await api(w,'post',integration+'/connect',person).send({capabilities}).expect(200);
  const url=new URL(body.url);
  const state=url.searchParams.get('state')!;
  expect(url.origin).toBe('https://accounts.google.com');
  expect(url.searchParams.get('access_type')).toBe('offline');
  expect(url.searchParams.get('scope')?.split(' ')).toEqual(['openid','email',...capabilities.map(item=>scopes[item])]);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  const previous=google;
  google=call=>{
    if(call.url.pathname==='/token'&&new URLSearchParams(call.body).get('grant_type')==='authorization_code') {
      const params=new URLSearchParams(call.body);
      expect(params.get('redirect_uri')).toBe(url.searchParams.get('redirect_uri'));
      expect(createHash('sha256').update(params.get('code_verifier')!).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
      return output({access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:3600,scope:capabilities.map(item=>scopes[item]).join(' ')});
    }
    if(call.url.pathname==='/v1/userinfo') {
      expect(call.headers.get('authorization')).toBe('Bearer fixture-access');
      return output({sub:'fixture-account-'+w,email:account,email_verified:true});
    }
    return previous(call);
  };
  if(finish) await finishConnection(w,state,person);
  return state;
}
async function finishConnection(w:string,state:string,person=owner) {
  const res=await api(w,'post',integration+'/finish',person).send({state,code:'fixture-code'}).expect(200);
  expect(res.body).toEqual({connected:true});
}
async function lead(w:string,email:string,person=owner) {
  return (await api(w,'post','/leads',person).send({name:'Fixture lead',company:'Fixture company',email,
    owner:person.id,permission:'Permitted',brief:'A standalone CRM record for Google integration tests.'}).expect(201)).body.id as string;
}
async function draft(w:string,leadId:string,recipient:string,approved=true,subject='Fixture outreach') {
  const id=(await api(w,'post','/leads/'+leadId+'/drafts').send({subject,body:'Approved fixture text',tone:'Professional',purpose:'Introduction',channel:'Email'})
    .expect(201)).body.id as string;
  const review={recipient,subject,version:1,confirmed:true,liveConfirmed:true};
  if(approved) await api(w,'post','/actions/'+id+'/approve').send(review).expect(200);
  return {id,review};
}
async function run() {expect(await processGoogleJob()).toBe(true);}
async function status(w:string,id:string) {
  return (await api(w,'get','/actions/'+id+'/gmail-status').expect(200)).body;
}
async function sync(w:string) {
  return (await api(w,'post',integration+'/sync').send({}).expect(202)).body.id as string;
}

it('binds Google OAuth to the owner and workspace, validates PKCE and callbacks, protects credentials and revokes access',async()=>{
  const w=await workspace(owner,true),second=await workspace();
  const state=await connect(w,['gmail_read'],owner,false);
  await http.get(root+integration+'/callback').query({state:'malformed',code:'fixture-code'}).expect(422);
  const redirected=await http.get(root+integration+'/callback').query({state,code:'fixture-code',returnUrl:'https://example.test'}).expect(303);
  expect(new URL(redirected.headers.location).pathname).toBe('/automations');
  expect(new URLSearchParams(new URL(redirected.headers.location).hash.slice(1)).get('googleState')).toBe(state);
  expect(redirected.headers['referrer-policy']).toBe('no-referrer');
  expect(redirected.headers['cache-control']).toBe('no-store');
  await api(second,'post',integration+'/finish').send({state,code:'fixture-code'}).expect(404);
  await api(w,'post',integration+'/finish',rep).send({state,code:'fixture-code'}).expect(403);
  await api(w,'post',integration+'/connect',rep).send({capabilities:['calendar']}).expect(403);
  const expired=await connect(second,['calendar'],owner,false);
  await pool.query("update leadforge.google_oauth_states set expires_at=now()-interval '1 minute' where workspace_id=$1",[second]);
  await api(second,'post',integration+'/finish').send({state:expired,code:'fixture-code'}).expect(404);
  // Keep the PKCE expectation for the nonce used by the first workspace.
  const current=await connect(w,['gmail_read'],owner,false);
  await finishConnection(w,current);
  await api(w,'post',integration+'/finish').send({state:current,code:'fixture-code'}).expect(404);
  const encrypted=await pool.query('select refresh_cipher,access_cipher from leadforge.google_tokens where workspace_id=$1',[w]);
  expect(encrypted.rows[0].refresh_cipher).not.toContain('fixture-refresh');
  expect(encrypted.rows[0].access_cipher).not.toContain('fixture-access');
  await expect(transaction(db=>db.query('select * from google_tokens where workspace_id=$1',[w]),owner.id)).rejects.toMatchObject({code:'42501'});
  expect((await api(w,'get',integration).expect(200)).body.connection).toMatchObject({email:account,state:'Connected'});
  await api(w,'get',integration,other).expect(404);
  google=call=>{
    expect(call.url.pathname).toBe('/revoke');
    expect(new URLSearchParams(call.body).get('token')).toBe('fixture-refresh');
    return new Response(null,{status:200});
  };
  await api(w,'post',integration+'/disconnect').send({}).expect(202,{state:'Disconnecting'});
  await api(w,'post',integration+'/sync').send({}).expect(409);
  await run();
  expect(await processGoogleJob()).toBe(false);
  expect((await api(w,'get',integration).expect(200)).body.connection.state).toBe('Disconnected');
  expect((await pool.query('select 1 from leadforge.google_tokens where workspace_id=$1',[w])).rowCount).toBe(0);
});

it('imports labeled Gmail messages with durable history, resumes interrupted sync, links CRM records and uses existing reply automation',async()=>{
  const w=await workspace(owner,true),second=await workspace(other);
  const matched='reply@example.test',unmatched='unmatched@example.test';
  const leadId=await lead(w,matched),otherLead=await lead(second,matched,other);
  await connect(w,['gmail_read']);
  await api(w,'patch',integration+'/settings').send({analyzeIncoming:true}).expect(200);
  await api(w,'post','/rules').send({name:'Gmail proposal fixture',trigger:'Conversation analysis completed',enabled:true,
    conditions:[{field:'proposalRequested',op:'eq',value:true}],actions:[{type:'generate_draft',purpose:'Proposal',tone:'Professional'}]}).expect(200);
  const time=new Date('2026-12-06T15:14:13Z');
  const raw=(sender:string,text:string)=>Buffer.from('From: '+sender+'\r\nTo: '+account+'\r\nSubject: Fixture email\r\n\r\n'+text).toString('base64url');
  const original=raw(matched,'Could you send us a proposal?');
  let stale=false;
  google=call=>{
    const route=call.url.pathname.split('/').at(-1);
    if(route==='labels') return output({labels:[{id:'label-1',name:'LeadForge'}]});
    if(route==='profile') return output({historyId:stale?'150':'100'});
    if(route==='messages') {
      expect(call.url.searchParams.get('labelIds')).toBe('label-1');
      return call.url.searchParams.get('pageToken')==='next-full'?output({messages:[{id:'manual'}]}):
        output({messages:[{id:'first'}],nextPageToken:'next-full'});
    }
    if(route==='history') {
      expect(call.url.searchParams.get('labelId')).toBe('label-1');
      if(stale) return output({error:{status:'NOT_FOUND'}},404);
      expect(call.url.searchParams.get('startHistoryId')).toBe('100');
      return output({historyId:'101',history:[{messagesAdded:[{message:{id:'first'}}],labelsAdded:[{message:{id:'first'}},{message:{id:'next'}}]}]});
    }
    const id=route!;
    return output({id,threadId:id==='manual'?'thread-2':'thread-1',labelIds:['label-1'],internalDate:String(time.getTime()),
      raw:id==='first'?original:id==='manual'?raw(unmatched,'Unmatched message'):raw(matched,'Please stop contacting me.')});
  };
  await scheduleGoogleSync();
  const job=await sync(w);
  expect(await sync(w)).toBe(job);
  await pool.query("update leadforge.google_jobs set state='Running',lease=gen_random_uuid(),attempts=1,lease_until=now()-interval '1 second' where id=$1",[job]);
  await run();
  const checkpoint=await pool.query('select state,payload from leadforge.google_jobs where workspace_id=$1 and id=$2',[w,job]);
  expect(checkpoint.rows[0]).toMatchObject({state:'Queued',payload:{page:'next-full',imported:1}});
  await run();
  const {body:threads}=await api(w,'get','/gmail/threads').expect(200);
  expect(threads).toHaveLength(2);
  expect(threads.find((item:{lead_id:string})=>item.lead_id)).toMatchObject({lead_id:leadId,provider_thread_id:'thread-1'});
  const manual=threads.find((item:{provider_thread_id:string})=>item.provider_thread_id==='thread-2').id;
  await api(w,'get','/gmail/threads',rep).expect(403);
  await api(second,'get','/gmail/threads/'+manual,other).expect(404);
  await api(w,'post','/gmail/threads/'+manual+'/link').send({leadId:otherLead}).expect(404);
  await api(w,'post','/gmail/threads/'+manual+'/link').send({leadId}).expect(200);
  await api(w,'post','/gmail/threads/'+manual+'/link').send({leadId}).expect(200);
  const recorded=await pool.query("select raw_mime,occurred_at from leadforge.gmail_messages where workspace_id=$1 and provider_id='first'",[w]);
  expect(recorded.rows).toEqual([{raw_mime:original,occurred_at:time}]);
  await expect(transaction(db=>db.query('select raw_mime from gmail_messages where workspace_id=$1',[w]),owner.id)).rejects.toMatchObject({code:'42501'});
  expect((await transaction(db=>db.query('select id from gmail_threads where workspace_id=$1',[w]),other.id)).rows).toEqual([]);
  await sync(w);
  await run();
  const {body:activities}=await api(w,'get','/activities').expect(200);
  expect(activities.filter((item:{source:string})=>item.source==='Gmail')).toHaveLength(3);
  const optOut=activities.find((item:{body:string})=>item.body.includes('Please stop contacting me.'));
  expect((await api(w,'get','/activities/'+optOut.id+'/reply-analysis').expect(200)).body.optOutQuote).toContain('stop contacting');
  expect((await api(w,'get','/leads/'+leadId).expect(200)).body.permission).toBe('Permitted');
  await expect.poll(async()=>(await api(w,'get','/rules').expect(200)).body.history.find((item:{name:string})=>item.name==='Gmail proposal fixture')?.state,
    {timeout:11000,interval:230}).toBe('Complete');
  stale=true;
  await sync(w);
  await run();
  await run();
  expect((await pool.query('select history_id from leadforge.google_connections where workspace_id=$1',[w])).rows[0].history_id).toBe('150');
  expect((await pool.query('select 1 from leadforge.gmail_messages where workspace_id=$1',[w])).rowCount).toBe(3);
});

it('refreshes expired credentials, records revoked grants, and prevents work after disconnect',async()=>{
  const w=await workspace();
  await connect(w,['gmail_read']);
  await pool.query("update leadforge.google_tokens set expires_at=now()-interval '1 hour' where workspace_id=$1",[w]);
  let revoked=false;
  google=call=>{
    if(call.url.pathname==='/token') {
      const form=new URLSearchParams(call.body);
      expect(form.get('grant_type')).toBe('refresh_token');
      expect(form.get('refresh_token')).toBe('fixture-refresh');
      return revoked?output({error:'invalid_grant'},400):output({access_token:'refreshed-token',expires_in:3600,scope:scopes.gmail_read});
    }
    expect(call.headers.get('authorization')).toBe('Bearer refreshed-token');
    if(call.url.pathname.endsWith('/labels')) return output({labels:[{id:'label-1',name:'LeadForge'}]});
    if(call.url.pathname.endsWith('/profile')) return output({historyId:'500'});
    return output({});
  };
  await sync(w);
  await run();
  expect((await api(w,'get',integration).expect(200)).body.connection.last_sync_at).toBeTruthy();
  revoked=true;
  await pool.query("update leadforge.google_tokens set expires_at=now()-interval '1 hour' where workspace_id=$1",[w]);
  await sync(w);
  await run();
  expect((await api(w,'get',integration).expect(200)).body.connection.state).toBe('Reconnect required');
  await api(w,'post',integration+'/sync').send({}).expect(409);
  google=()=>output({error:'invalid_token'},400);
  await api(w,'post',integration+'/disconnect').send({}).expect(202);
  await run();
  expect((await api(w,'get',integration).expect(200)).body.connection.state).toBe('Disconnected');
});

it('requires real-send confirmation and exact approval, blocks edits and opt-outs, and dispatches one mocked provider send',async()=>{
  const w=await workspace(owner,true);
  await connect(w);
  const address='outreach@example.test',leadId=await lead(w,address);
  const first=await draft(w,leadId,address,false);
  const action=(id:string,person=owner)=>api(w,'post','/actions/'+id+'/gmail-deliver',person);
  await action(first.id).send(first.review).expect(422);
  vi.stubEnv('GOOGLE_LIVE_OUTREACH','true');
  await action(first.id).send({...first.review,liveConfirmed:false}).expect(422);
  await action(first.id,rep).send(first.review).expect(403);
  await action(first.id).send(first.review).expect(409);
  await api(w,'post','/actions/'+first.id+'/approve').send(first.review).expect(200);
  await action(first.id).send(first.review).expect(202);
  await api(w,'patch','/drafts/'+first.id).send({subject:'Changed subject',body:'Changed message'}).expect(200);
  await run();
  expect((await status(w,first.id)).state).toBe('Blocked');
  const approved=await draft(w,leadId,address);
  const count=()=>calls.filter(call=>call.url.pathname.endsWith('/send')).length;
  google=call=>{
    expect(call.url.pathname).toMatch(/\/messages\/send$/);
    expect(call.method).toBe('POST');
    const mime=Buffer.from(JSON.parse(call.body).raw,'base64url').toString();
    expect(mime).toContain('Message-ID: <'+gmailMessageIdentifier(approved.id)+'>');
    expect(mime).toContain('To: '+address+'\r\n');
    return output({id:'sent-1',threadId:'sent-thread-1'});
  };
  const attempts=await Promise.all([action(approved.id).send(approved.review).expect(202),action(approved.id).send(approved.review).expect(202)]);
  expect(attempts[0].body.id).toBe(attempts[1].body.id);
  expect(await Promise.all([processGoogleJob(),processGoogleJob()])).toContain(true);
  expect((await status(w,approved.id)).result.messageId).toBe('sent-1');
  await action(approved.id).send(approved.review).expect(202);
  expect(await processGoogleJob()).toBe(false);
  expect(count()).toBe(1);
  const blocked=await draft(w,leadId,address);
  await action(blocked.id).send(blocked.review).expect(202);
  await api(w,'patch','/leads/'+leadId).send({permission:'Opted out',expectedPermission:'Permitted'}).expect(200);
  expect((await status(w,blocked.id)).state).toBe('Blocked');
  expect(await processGoogleJob()).toBe(false);
  expect(count()).toBe(1);
  expect((await api(w,'get','/activities').expect(200)).body.filter((item:{source:string})=>item.source==='Gmail delivery')).toHaveLength(1);
});

it('never resends uncertain Gmail requests and reconciles using a read-only Sent lookup',async()=>{
  const w=await workspace();
  await connect(w,['gmail_read','gmail_send']);
  vi.stubEnv('GOOGLE_LIVE_OUTREACH','true');
  const address='uncertain@example.test',leadId=await lead(w,address);
  const item=await draft(w,leadId,address);
  const enqueue=()=>api(w,'post','/actions/'+item.id+'/gmail-deliver').send(item.review).expect(202);
  google=call=>call.url.pathname.endsWith('/send')?output({error:{status:'UNAVAILABLE'}},503):output({});
  await enqueue();
  await run();
  expect((await status(w,item.id)).state).toBe('Unknown');
  await enqueue();
  expect(await processGoogleJob()).toBe(false);
  await api(w,'post','/actions/'+item.id+'/gmail-reconcile').send({}).expect(202);
  await run();
  expect((await status(w,item.id)).state).toBe('Unknown');
  google=call=>{
    if(call.url.pathname.endsWith('/sent-uncertain')) {
      expect(call.url.searchParams.get('format')).toBe('metadata');
      return output({id:'sent-uncertain',threadId:'sent-thread',internalDate:'1796661000000',labelIds:['SENT'],
        payload:{headers:[{name:'Message-ID',value:'<'+gmailMessageIdentifier(item.id)+'>'}]}});
    }
    expect(call.url.searchParams.get('q')).toBe('in:sent rfc822msgid:'+gmailMessageIdentifier(item.id));
    return output({messages:[{id:'sent-uncertain',threadId:'sent-thread'}]});
  };
  await api(w,'post','/actions/'+item.id+'/gmail-reconcile').send({}).expect(202);
  await run();
  expect((await status(w,item.id)).result.messageId).toBe('sent-uncertain');
  const crash=await draft(w,leadId,address);
  const {body:attempt}=await api(w,'post','/actions/'+crash.id+'/gmail-deliver').send(crash.review).expect(202);
  await pool.query("update leadforge.google_jobs set state='Running',lease=gen_random_uuid(),attempts=1,lease_until=now()-interval '1 second' where id=$1",[attempt.id]);
  expect(await processGoogleJob()).toBe(false);
  expect((await status(w,crash.id)).state).toBe('Unknown');
  expect(calls.filter(call=>call.url.pathname.endsWith('/send'))).toHaveLength(1);
});

it('creates versioned Calendar meetings idempotently, handles time zones and recovers without repeating invitations',async()=>{
  const w=await workspace(owner,true),second=await workspace(other);
  const targetId=await lead(w,'meeting@example.test');
  await connect(w,['calendar']);
  const details={title:'Time-zone fixture',description:'Calendar fixture',start:'2026-12-09T10:00:00+05:00',
    end:'2026-12-09T10:30:00+05:00',timeZone:'Asia/Karachi',attendees:[],confirmed:true,invitationsConfirmed:false};
  const payload={targetKind:'lead',targetId,details};
  const key=randomUUID();
  const schedule=(data:unknown=payload,keyValue=key,person=owner)=>api(w,'post','/google/meetings',person).set('Idempotency-Key',keyValue).send(data as object);
  await schedule({...payload,details:{...details,confirmed:false}},randomUUID()).expect(422);
  await schedule({...payload,details:{...details,start:'2026-12-09T10:00:00+04:00'}},randomUUID()).expect(422);
  await schedule({...payload,details:{...details,attendees:['outside@example.test'],invitationsConfirmed:true}},randomUUID()).expect(422);
  await schedule(payload,randomUUID(),rep).expect(403);
  const {body:created}=await schedule().expect(202);
  expect((await schedule().expect(202)).body).toEqual(created);
  vi.stubEnv('GOOGLE_LIVE_INVITES','true');
  await schedule({...payload,details:{...details,attendees:['outside@example.test']}},randomUUID()).expect(422);
  const events=new Map<string,Record<string,unknown>>();
  let loseResponse=false;
  google=call=>{
    const path=call.url.pathname.split('/').at(-1)!;
    if(call.method==='GET') return events.has(path)?output(events.get(path)):output({error:{status:'NOT_FOUND'}},404);
    if(call.method==='DELETE') {
      expect(call.url.searchParams.get('sendUpdates')).toBe('none');
      expect(call.headers.get('if-match')).toBe('etag-2');
      events.delete(path);
      return new Response(null,{status:204});
    }
    const incoming=JSON.parse(call.body);
    const id=incoming.id||path;
    expect(incoming.start).toEqual({dateTime:details.start,timeZone:details.timeZone});
    expect(call.url.searchParams.get('sendUpdates')).toBe(incoming.attendees.length?'all':'none');
    if(call.method==='PATCH') expect(call.headers.get('if-match')).toBe('etag-1');
    const stored={...incoming,id,etag:call.method==='POST'?'etag-1':'etag-2'};
    events.set(id,stored);
    return loseResponse?output({error:{status:'UNAVAILABLE'}},503):output(stored);
  };
  await run();
  const meetings=async()=>(await api(w,'get','/google/meetings').expect(200)).body;
  expect(await meetings()).toMatchObject([{id:created.id,provider_event_id:created.id.replaceAll('-',''),state:'Active',version:1}]);
  expect((await api(second,'get','/google/meetings',other).expect(200)).body).toEqual([]);
  const changes={version:1,confirmed:true,details:{...details,title:'Updated meeting'}};
  await api(w,'patch','/google/meetings/'+created.id).send(changes).expect(202);
  await api(w,'patch','/google/meetings/'+created.id).send(changes).expect(409);
  await run();
  await api(w,'post','/google/meetings/'+created.id+'/cancel').send({version:2,confirmed:true}).expect(202);
  await run();
  expect(await meetings()).toMatchObject([{id:created.id,state:'Cancelled',version:3}]);
  loseResponse=true;
  const withGuest=await schedule({...payload,details:{...details,attendees:['outside@example.test'],invitationsConfirmed:true}},randomUUID()).expect(202);
  await run();
  expect((await meetings()).find((item:{id:string})=>item.id===withGuest.body.id).state).toBe('Unknown');
  vi.stubEnv('GOOGLE_LIVE_INVITES','false');
  await api(w,'post','/google/meetings/'+withGuest.body.id+'/retry').send({version:1,confirmed:true}).expect(202);
  await run();
  expect((await meetings()).find((item:{id:string})=>item.id===withGuest.body.id).state).toBe('Active');
  expect(calls.filter(call=>call.url.searchParams.get('sendUpdates')==='all')).toHaveLength(1);
  expect(events.size).toBe(1);
});
