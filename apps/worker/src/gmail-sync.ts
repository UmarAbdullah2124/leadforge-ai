import type { PoolClient } from 'pg';
import { simpleParser,type AddressObject } from 'mailparser';
import { z } from 'zod';
import { googleConnection,type ConnectionRow } from '../../api/src/google/access';
import { linkGmailMessages } from '../../api/src/google/inbox';
import { gmailHistory,gmailLabel,gmailList,gmailMessage,gmailProfile,GoogleError } from '../../api/src/google/provider';
import { first,localDate,rows } from '../../api/src/db';
import { required } from '../../api/src/domain';

const cursor=z.object({label:z.string(),start:z.string(),mode:z.enum(['full','history']),page:z.string().optional(),
  batch:z.object({keys:z.array(z.string()),next:z.string().optional(),latest:z.string()}).optional()});
type Cursor=z.infer<typeof cursor>;
type Message=Awaited<ReturnType<typeof readMessage>>;
const clean=(input:string)=>input.replaceAll('\0','');
function addresses(items?:AddressObject|AddressObject[]) {
  return [...new Set([items||[]].flat().flatMap(item=>item.value).flatMap(item=>item.address?[item.address.toLowerCase()]:[]))];
}

async function readMessage(token:string,id:string,email:string) {
  const item=await gmailMessage(token,id);
  const original=await simpleParser(Buffer.from(item.raw,'base64url'),{skipImageLinks:true,skipTextToHtml:true});
  const sender=addresses(original.from)[0]||'';
  const date=new Date(Number(item.internalDate));
  if(!Number.isFinite(date.getTime())) throw new GoogleError(422,'date','A Gmail message has an invalid timestamp.');
  return {item,sender,date,recipients:addresses(original.to),body:clean(original.text||'').slice(0,30000),
    title:clean(original.subject||'').trim().slice(0,300)||'(No subject)',
    direction:item.labelIds.includes('SENT')||sender===email?'Outgoing':'Incoming'};
}

export async function fetchGmailPage(token:string,connection:ConnectionRow,labelName:string,payload:unknown) {
  let state=cursor.safeParse(payload).data;
  if(!state) {
    const label=await gmailLabel(token,labelName);
    state=connection.history_id?{label,start:connection.history_id,mode:'history'}:
      {label,start:(await gmailProfile(token)).historyId,mode:'full'};
  }
  let page=state.batch;
  if(!page&&state.mode==='history') {
    try {page=await history(token,state);}
    catch(error) {
      if(!(error instanceof GoogleError)||error.status!==404) throw error;
      state={label:state.label,start:(await gmailProfile(token)).historyId,mode:'full'};
      page=await full(token,state);
    }
  }
  page??=await full(token,state);
  let skipped=0;
  const messages=await Promise.all(page.keys.slice(0,5).map(async id=>{
    try {return await readMessage(token,id,connection.email);}
    catch(error) {
      if(!(error instanceof GoogleError)||![404,413].includes(error.status)) throw error;
      skipped++;
      return null;
    }
  }));
  const remaining=page.keys.slice(5);
  const next=remaining.length?{...state,batch:{...page,keys:remaining}}:
    page.next?{...state,page:page.next,batch:undefined}:null;
  const label=state.label;
  return {messages:messages.filter(message=>message?.item.labelIds.includes(label)).filter(message=>message!==null),latest:page.latest,next,skipped};
}

async function full(token:string,state:Cursor) {
  const params=new URLSearchParams({labelIds:state.label,maxResults:'20',q:'newer_than:30d'});
  if(state.page) params.set('pageToken',state.page);
  const page=await gmailList(token,params);
  return {keys:page.messages.map(item=>item.id),next:page.nextPageToken,latest:state.start};
}

async function history(token:string,state:Cursor) {
  const params=new URLSearchParams({startHistoryId:state.start,labelId:state.label,maxResults:'20'});
  params.append('historyTypes','messageAdded');
  params.append('historyTypes','labelAdded');
  if(state.page) params.set('pageToken',state.page);
  const page=await gmailHistory(token,params);
  return {keys:[...new Set(page.history.flatMap(item=>[...item.messagesAdded,...item.labelsAdded]).map(item=>item.message.id))],
    next:page.nextPageToken,latest:page.historyId};
}

export async function importGmailPage(db:PoolClient,connection:ConnectionRow,messages:Message[]) {
  const w=connection.workspace_id;
  const current=await googleConnection(db,w,'gmail_read',connection.generation,true);
  const workspace=required(await first<{timezone:string}>(db,'select timezone from workspaces where id=$1',[w]));
  let imported=0;
  const touched=new Map<string,string>();
  for(const {item,sender,recipients,date,title,direction,body} of messages) {
    const participants=direction==='Incoming'?[sender]:recipients;
    const matches=await rows<{id:string}>(db,`select l.id from leads l join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id)
      where l.workspace_id=$1 and lower(c.email)=any($2::text[]) and l.status<>'Archived' order by l.id limit 2`,[w,participants]);
    const lead=matches.length===1?matches[0].id:null;
    const thread=required(await first<{id:string;lead_id:string|null;manually_linked:boolean}>(db,`insert into gmail_threads(workspace_id,subject_id,
      provider_thread_id,lead_id,title,last_message_at) values($1,$2,$3,$4,$5,$6)
      on conflict(workspace_id,subject_id,provider_thread_id) do update set
      title=case when gmail_threads.last_message_at<=excluded.last_message_at then excluded.title else gmail_threads.title end,
      last_message_at=greatest(gmail_threads.last_message_at,excluded.last_message_at)
      returning id,lead_id,manually_linked`,[w,current.subject,item.threadId,lead,title,date]));
    const inserted=await db.query(`insert into gmail_messages(workspace_id,thread_id,subject_id,provider_id,sender,recipients,title,body,raw_mime,direction,occurred_at,eligible)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict do nothing`,[w,thread.id,current.subject,item.id,sender,recipients,title,body,item.raw,
        direction,date,thread.manually_linked||!!thread.lead_id&&thread.lead_id===lead]);
    imported+=inserted.rowCount||0;
    if(thread.lead_id) touched.set(thread.id,thread.lead_id);
  }
  for(const [thread,lead] of touched) await linkGmailMessages({db,w,actor:current.actor_id,role:'owner',date:localDate(workspace.timezone)},
    thread,lead,current.analyze_incoming);
  return imported;
}
