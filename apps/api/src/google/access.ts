import type { PoolClient } from 'pg';
import type { GoogleCapability,GoogleConnection,GoogleJobStatus } from '@leadforge/shared';
import { first } from '../db';
import { ApiError,required } from '../domain';
import { decryptGoogleSecret,encryptGoogleSecret,refreshGoogleToken,scopes } from './provider';

export interface ConnectionRow extends GoogleConnection {
  workspace_id:string;actor_id:string;subject:string;generation:number;history_id:string|null;
}
interface TokenRow {refresh_cipher:string;access_cipher:string;expires_at:Date}

export async function googleConnection(db:PoolClient,w:string,capability:GoogleCapability,generation?:number,lock=false) {
  const connection=await first<ConnectionRow>(db,'select * from google_connections where workspace_id=$1'+(lock?' for update':''),[w]);
  if(connection?.state!=='Connected'||!connection.capabilities.includes(capability)||
    (generation!==undefined&&generation!==connection.generation)) {
    throw new ApiError(409,'GOOGLE_CONNECTION','A current Google connection with this permission is required.');
  }
  const owner=await first(db,"select 1 from memberships where workspace_id=$1 and user_id=$2 and role='owner'"+(lock?' for share':''),[w,connection.actor_id]);
  if(!owner) throw new ApiError(403,'GOOGLE_OWNER','The Google connection owner lost access. Reconnect as a current owner.');
  return connection;
}

export async function googleAccess(db:PoolClient,connection:ConnectionRow) {
  const w=connection.workspace_id;
  const token=required(await first<TokenRow>(db,'select * from google_tokens where workspace_id=$1 for update',[w]),'Google credentials are unavailable.');
  if(token.expires_at.getTime()>Date.now()+60000) return decryptGoogleSecret(token.access_cipher,w,connection.subject+':access');
  const next=await refreshGoogleToken(decryptGoogleSecret(token.refresh_cipher,w,connection.subject+':refresh'));
  if(next.scope&&!connection.capabilities.every(capability=>next.scope!.split(' ').includes(scopes[capability]))) {
    throw new ApiError(403,'GOOGLE_SCOPE','Google revoked a required permission. Reconnect the account.');
  }
  await db.query(`update google_tokens set access_cipher=$2,expires_at=$3,refresh_cipher=coalesce($4,refresh_cipher)
    where workspace_id=$1`,[w,encryptGoogleSecret(next.access_token,w,connection.subject+':access'),new Date(Date.now()+next.expires_in*1000),
      next.refresh_token?encryptGoogleSecret(next.refresh_token,w,connection.subject+':refresh'):null]);
  return next.access_token;
}

export async function enqueueGoogle(db:PoolClient,connection:Pick<ConnectionRow,'workspace_id'|'generation'>,actor:string,kind:GoogleJobStatus['kind'],
  options:{versionId?:string;meetingId?:string;payload?:object}={}) {
  return first<{id:string;state:string}>(db,`insert into google_jobs(workspace_id,actor_id,generation,kind,version_id,meeting_id,payload)
    values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing returning id,state`,
    [connection.workspace_id,actor,connection.generation,kind,options.versionId??null,options.meetingId??null,options.payload??{}]);
}
