import type { PoolClient } from 'pg';
import type { WorkspaceActor } from '../http';
import { first } from '../db';
import { ApiError,required } from '../domain';
import { enqueueJob } from '../services/jobs';

interface ImportedMessage {subject_id:string;provider_id:string;activity_id:string|null;title:string;body:string;
  direction:'Incoming'|'Outgoing';occurred_at:Date}

export async function linkGmailMessages(c:WorkspaceActor,threadId:string,leadId:string,analyze:boolean,manual=false) {
  const {db,w,actor}=c;
  const lead=required(await first<{status:string}>(db,'select status from leads where workspace_id=$1 and id=$2',[w,leadId]));
  const messages=(await db.query<ImportedMessage>(`select subject_id,provider_id,activity_id,title,body,direction,occurred_at
    from gmail_messages where workspace_id=$1 and thread_id=$2 and activity_id is null and (eligible or $3)
    order by occurred_at,provider_id for update`,[w,threadId,manual])).rows;
  for(const message of messages) {
    const sent=message.direction==='Outgoing'?await first<{id:string}>(db,`select a.id from google_jobs j
      join activities a on a.workspace_id=j.workspace_id and a.id::text=j.result->>'activityId'
      where j.workspace_id=$1 and j.kind='send' and j.state='Complete' and j.result->>'messageId'=$2
        and j.result->>'subjectId'=$3 and a.lead_id=$4`,[w,message.provider_id,message.subject_id,leadId]):undefined;
    const activity=sent||required(await first<{id:string}>(db,`insert into activities(workspace_id,lead_id,title,body,source,source_ref,date,actor_id,direction,occurred_at)
      select $1,$2,$3,$4,'Gmail',$5,($6::timestamptz at time zone timezone)::date,$7,$8,$6 from workspaces where id=$1
      returning id`,[w,leadId,message.title,message.body,threadId+':'+message.provider_id,message.occurred_at,actor,message.direction]));
    await db.query('update gmail_messages set activity_id=$4 where workspace_id=$1 and subject_id=$2 and provider_id=$3',
      [w,message.subject_id,message.provider_id,activity.id]);
    if(analyze&&message.direction==='Incoming'&&message.body.trim()&&lead.status!=='Archived') {
      await db.query('savepoint gmail_analysis');
      try {await enqueueJob(c,undefined,'reply_extract',leadId,{},activity.id);}
      catch(error) {
        await db.query('rollback to savepoint gmail_analysis');
        if(!(error instanceof ApiError)||error.status!==429) throw error;
        // The imported message remains eligible for manual analysis when the hourly allowance is exhausted.
      }
      await db.query('release savepoint gmail_analysis');
    }
  }
}

export function proveMeetingRecord(db:PoolClient,w:string,kind:'task'|'lead'|'deal',target:string) {
  const sql={task:'select id from tasks where workspace_id=$1 and id=$2',
    lead:"select id from leads where workspace_id=$1 and id=$2 and status<>'Archived'",
    deal:'select id from deals where workspace_id=$1 and id=$2'};
  return first(db,sql[kind],[w,target]);
}
