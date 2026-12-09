import { createCipheriv,createDecipheriv,createHash,randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { GoogleCapability,MeetingDetails } from '@leadforge/shared';
import { ApiError } from '../domain';
import { hostedDemo } from '../demo';

const oauth='https://oauth2.googleapis.com';
const gmail='https://gmail.googleapis.com/gmail/v1/users/me';
const calendar='https://www.googleapis.com/calendar/v3/calendars/primary/events';
export const scopes:Record<GoogleCapability,string>={
  gmail_read:'https://www.googleapis.com/auth/gmail.readonly',
  gmail_send:'https://www.googleapis.com/auth/gmail.send',
  calendar:'https://www.googleapis.com/auth/calendar.events.owned',
};

function safeUrl(value:string) {
  const url=new URL(value);
  if(url.username||url.password||url.search||url.hash||
    (url.protocol!=='https:'&&!(['localhost','127.0.0.1','[::1]'].includes(url.hostname)&&url.protocol==='http:'))) {
    throw new Error('Use an HTTPS Google redirect URL or a local loopback address.');
  }
  return url;
}
export function googleConfig() {
  const {GOOGLE_CLIENT_ID:clientId,GOOGLE_CLIENT_SECRET:clientSecret,GOOGLE_TOKEN_KEY_BASE64:keyValue}=process.env;
  if(hostedDemo||!clientId||!clientSecret||!keyValue) return null;
  const key=Buffer.from(keyValue,'base64');
  if(key.length!==32) return null;
  try {
    const appOrigin=safeUrl(process.env.APP_ORIGIN||'http://localhost:5173').origin;
    const redirect=safeUrl(process.env.GOOGLE_REDIRECT_URI||appOrigin+'/api/v1/integrations/google/callback').href;
    return {clientId,clientSecret,key,redirect,appOrigin,label:process.env.GOOGLE_GMAIL_LABEL?.trim()||'LeadForge'};
  } catch {return null;}
}
export function configuredGoogle() {
  const config=googleConfig();
  if(!config) throw new ApiError(503,'GOOGLE_CONFIGURATION','Configure the Google OAuth client and token encryption key on the server.');
  return config;
}
export const liveOutreach=()=>!!googleConfig()&&process.env.GOOGLE_LIVE_OUTREACH==='true';
export const liveInvites=()=>!!googleConfig()&&process.env.GOOGLE_LIVE_INVITES==='true';
export const oauthHash=(state:string)=>createHash('sha256').update(state).digest('hex');

export function encryptGoogleSecret(value:string,workspace:string,purpose:string) {
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',configuredGoogle().key,iv);
  cipher.setAAD(Buffer.from(workspace+':'+purpose));
  return Buffer.concat([iv,cipher.update(value,'utf8'),cipher.final(),cipher.getAuthTag()]).toString('base64url');
}
export function decryptGoogleSecret(value:string,workspace:string,purpose:string) {
  try {
    const bytes=Buffer.from(value,'base64url');
    const decipher=createDecipheriv('aes-256-gcm',configuredGoogle().key,bytes.subarray(0,12));
    decipher.setAAD(Buffer.from(workspace+':'+purpose));
    decipher.setAuthTag(bytes.subarray(-16));
    return Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString('utf8');
  } catch {throw new GoogleError(401,'invalid_grant','The Google credential cannot be read. Reconnect the account.');}
}
export function googleAuthorization(state:string,verifier:string,capabilities:GoogleCapability[]) {
  const config=configuredGoogle();
  const params=new URLSearchParams({client_id:config.clientId,redirect_uri:config.redirect,response_type:'code',
    access_type:'offline',prompt:'consent',state,code_challenge_method:'S256',
    code_challenge:createHash('sha256').update(verifier).digest('base64url'),
    scope:['openid','email',...capabilities.map(key=>scopes[key])].join(' ')});
  return 'https://accounts.google.com/o/oauth2/v2/auth?'+params;
}

export class GoogleError extends Error {
  constructor(readonly status:number,readonly reason:string,message:string) { super(message); }
  get uncertain() {return !this.status||this.status>=500||this.status===408||this.status===429;}
  get invalidGrant() {return this.reason==='invalid_grant';}
}
async function googleRequest(url:string,options:RequestInit={},token?:string,maxBytes=6*1024*1024):Promise<unknown> {
  try {
    const headers=new Headers(options.headers);
    if(token) headers.set('Authorization','Bearer '+token);
    const response=await fetch(url,{...options,headers,redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!response.ok) {
      const err=await response.json().catch(()=>null) as {error?:string|{status?:string}}|null;
      const reason=typeof err?.error==='string'?err.error:err?.error?.status||'http';
      throw new GoogleError(response.status,reason,reason==='invalid_grant'?'Google access expired or was revoked. Reconnect the account.'
        :response.status===403?'Google denied access. Check the granted scopes and enable the API in Google Cloud.'
        :response.status===401?'Google rejected the access token. Reconnect if refreshing does not resolve it.'
        :'Google returned HTTP '+response.status+'.');
    }
    if(response.status===204||!response.body) return {};
    const reader=response.body.getReader();
    const chunks:Uint8Array[]=[];
    let total=0;
    try {
      for(;;) {
        const {done,value}=await reader.read();
        if(done) break;
        total+=value.byteLength;
        if(total>maxBytes) throw new GoogleError(413,'size','The Google response exceeds the local import limit.');
        chunks.push(value);
      }
      const body=Buffer.concat(chunks).toString('utf8');
      return body?JSON.parse(body):{};
    } finally {await reader.cancel();}
  } catch(error) {
    if(error instanceof GoogleError) throw error;
    throw new GoogleError(0,'transport','Google did not return a usable response.');
  }
}
export const googleToken=z.object({access_token:z.string().min(1),refresh_token:z.string().min(1).optional(),expires_in:z.number().positive(),scope:z.string().optional()});
async function requestToken(params:Record<string,string>) {
  const {clientId,clientSecret}=configuredGoogle();
  return googleToken.parse(await googleRequest(oauth+'/token',{method:'POST',
    body:new URLSearchParams({client_id:clientId,client_secret:clientSecret,...params})}));
}
export function exchangeGoogleCode(code:string,verifier:string) {
  return requestToken({grant_type:'authorization_code',code,code_verifier:verifier,redirect_uri:configuredGoogle().redirect});
}
export function refreshGoogleToken(refresh:string) {
  return requestToken({grant_type:'refresh_token',refresh_token:refresh});
}
export async function googleAccount(token:string) {
  return z.object({sub:z.string().min(1).max(200),email:z.email(),email_verified:z.literal(true)})
    .parse(await googleRequest('https://openidconnect.googleapis.com/v1/userinfo',{},token));
}
export async function revokeGoogleToken(token:string) {
  try { await googleRequest(oauth+'/revoke',{method:'POST',body:new URLSearchParams({token})}); }
  catch(error) { if(!(error instanceof GoogleError)||error.status!==400||!['invalid_token','invalid_grant'].includes(error.reason)) throw error; }
}

export async function gmailLabel(token:string,label:string) {
  const list=z.object({labels:z.array(z.object({id:z.string(),name:z.string()})).optional()}).parse(await googleRequest(gmail+'/labels',{},token));
  const item=list.labels?.find(item=>item.name===label);
  if(!item) throw new GoogleError(422,'gmail_label','Create the Gmail label “'+label+'”, then label the conversations to import.');
  return item.id;
}
export async function gmailProfile(token:string) {
  return z.object({historyId:z.string().regex(/^\d+$/)}).parse(await googleRequest(gmail+'/profile',{},token));
}
const messageKey=z.object({id:z.string(),threadId:z.string().optional()});
export async function gmailList(token:string,params:URLSearchParams) {
  return z.object({messages:z.array(messageKey).default([]),nextPageToken:z.string().optional()})
    .parse(await googleRequest(gmail+'/messages?'+params,{},token));
}
const historyItems=z.array(z.object({message:messageKey})).default([]);
export async function gmailHistory(token:string,params:URLSearchParams) {
  return z.object({history:z.array(z.object({messagesAdded:historyItems,labelsAdded:historyItems})).default([]),
    historyId:z.string().regex(/^\d+$/),nextPageToken:z.string().optional()})
    .parse(await googleRequest(gmail+'/history?'+params,{},token));
}
export async function gmailMessage(token:string,id:string) {
  const message=z.object({id:z.string(),threadId:z.string(),labelIds:z.array(z.string()).default([]),internalDate:z.string().regex(/^\d+$/),
    raw:z.string()})
    .parse(await googleRequest(gmail+'/messages/'+encodeURIComponent(id)+'?format=raw',{},token));
  if(message.raw.length>5*1024*1024) throw new GoogleError(413,'size','The Gmail message exceeds the local import limit.');
  return message;
}
export function gmailMessageIdentifier(versionId:string) {return versionId+'@leadforge.local';}
export async function gmailSentReceipt(token:string,id:string,identifier:string) {
  const result=z.object({id:z.string(),threadId:z.string(),labelIds:z.array(z.string()),internalDate:z.string().regex(/^\d+$/),
    payload:z.object({headers:z.array(z.object({name:z.string(),value:z.string()}))})})
    .parse(await googleRequest(gmail+'/messages/'+encodeURIComponent(id)+'?format=metadata&metadataHeaders=Message-ID',{},token));
  const messageId=result.payload.headers.find(header=>header.name.toLowerCase()==='message-id')?.value.trim();
  const timestamp=new Date(Number(result.internalDate));
  if(result.id!==id||!result.labelIds.includes('SENT')||messageId!=='<'+identifier+'>'||!Number.isFinite(timestamp.getTime())) {
    throw new GoogleError(422,'reconciliation','Gmail could not verify the original sent message. The attempt remains uncertain.');
  }
  return {id:result.id,threadId:result.threadId,timestamp};
}
function safeAddress(address:string) {
  if(!z.email().safeParse(address).success||/[\r\n]/.test(address)) throw new GoogleError(422,'address','The email address is invalid.');
  return address;
}
export function gmailMime(sender:string,recipient:string,subject:string,body:string,identifier:string) {
  const words:string[]=[];
  let line='';
  for(const letter of subject) {
    if(Buffer.byteLength(line+letter)>40){words.push(line);line='';}
    line+=letter;
  }
  if(line) words.push(line);
  const encoded=words.map(word=>'=?UTF-8?B?'+Buffer.from(word).toString('base64')+'?=').join('\r\n ');
  const text=Buffer.from(body).toString('base64').match(/.{1,76}/g)?.join('\r\n')||'';
  return Buffer.from(`From: ${safeAddress(sender)}\r\nTo: ${safeAddress(recipient)}\r\nSubject: ${encoded}\r\nMessage-ID: <${safeAddress(identifier)}>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${text}\r\n`).toString('base64url');
}
export async function sendGmail(token:string,raw:string) {
  return z.object({id:z.string().min(1),threadId:z.string().min(1)}).parse(await googleRequest(gmail+'/messages/send',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({raw}),
  },token));
}

const calendarEvent=z.object({id:z.string().min(1),status:z.string().optional(),etag:z.string().optional(),
  attendees:z.array(z.object({email:z.string().optional()})).optional(),extendedProperties:z.object({private:z.record(z.string(),z.string()).optional()}).optional()});
export async function getCalendarEvent(token:string,eventId:string) {
  try {return calendarEvent.parse(await googleRequest(calendar+'/'+encodeURIComponent(eventId),{},token));}
  catch(error) {if(error instanceof GoogleError&&[404,410].includes(error.status)) return null;throw error;}
}
export async function writeCalendarEvent(token:string,eventId:string,meetingId:string,version:number,details:MeetingDetails,
  operation:'create'|'update'|'cancel',notify:boolean,etag?:string) {
  const headers=new Headers({'Content-Type':'application/json'});
  if(etag) headers.set('If-Match',etag);
  const url=calendar+(operation==='create'?'':'/'+encodeURIComponent(eventId))+'?sendUpdates='+(notify?'all':'none');
  if(operation==='cancel') {
    await googleRequest(url,{method:'DELETE',headers},token);
    return;
  }
  const event={...(operation==='create'?{id:eventId}:{}),summary:details.title,description:details.description,
    start:{dateTime:details.start,timeZone:details.timeZone},end:{dateTime:details.end,timeZone:details.timeZone},
    attendees:[...new Set(details.attendees)].map(email=>({email})),visibility:'private',
    guestsCanInviteOthers:false,extendedProperties:{private:{leadforgeId:meetingId,leadforgeVersion:String(version)}}};
  return calendarEvent.parse(await googleRequest(url,{method:operation==='create'?'POST':'PATCH',headers,body:JSON.stringify(event)},token));
}
