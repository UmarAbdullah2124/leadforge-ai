import { channels,purposes,tones } from '@leadforge/shared';
import { z } from 'zod';
import { first } from '../db';
import { ApiError,incomingReply,invalid,leadQuery,requestOnce,required } from '../domain';
import type { Lead } from '@leadforge/shared';
import { portfolioGemini } from '../demo';
import { portfolioLead,portfolioReply,portfolioReplyId } from '../portfolio-ai';
import type { WorkspaceActor } from '../http';

export const draftChoices=z.object({purpose:z.enum(purposes).default('Follow-up'),tone:z.enum(tones).default('Professional'),channel:z.enum(channels).default('Email')});
export type JobKind='qualify'|'draft'|'reply_extract';

export async function enqueueJob(c:WorkspaceActor,key:string|undefined,kind:JobKind,leadId:string,payload:unknown,activityId?:string) {
  const {db,w,actor}=c;
  const run=async()=>{
    const lead=required(await first<{status:string}>(db,'select status from leads where workspace_id=$1 and id=$2 for update',[w,leadId]));
    if(lead.status==='Archived') invalid('Restore this lead before requesting AI review.');
    if(activityId) {
      const reply=required(await incomingReply(db,w,activityId),'Incoming message is unavailable.');
      if(reply.lead_id!==leadId) invalid('The incoming message belongs to a different lead.');
      if(portfolioGemini&&(activityId!==portfolioReplyId(w)||reply.body!==portfolioReply.body))
        throw new ApiError(422,'PORTFOLIO_FIXTURES_ONLY','Choose the prepared fictional incoming message to analyze with Gemini.');
      const existing=await first<{id:string}>(db,"select id from jobs where workspace_id=$1 and activity_id=$2 and state<>'failed'",[w,activityId]);
      if(existing) return existing;
    } else if(portfolioGemini) {
      portfolioLead(w,required(await first<Lead>(db,leadQuery+' and l.id=$2',[w,leadId])));
    }
    await db.query('select pg_advisory_xact_lock(hashtextextended($1,1))',[w+actor]);
    if((await db.query("select 1 from jobs where workspace_id=$1 and actor_id=$2 and created_at>now()-interval '1 hour' limit 51",[w,actor])).rowCount!>=50) {
      throw new ApiError(429,'QUOTA','The hourly AI allowance has been reached. Manual editing remains available.');
    }
    if((await db.query("select 1 from jobs where workspace_id=$1 and state in ('queued','running') limit 300",[w])).rowCount!>=300) {
      throw new ApiError(429,'QUEUE_QUOTA','The workspace AI queue is full. Wait for pending work to finish.');
    }
    const job=required(await first<{id:string}>(db,'insert into jobs(workspace_id,actor_id,lead_id,kind,payload,activity_id) values($1,$2,$3,$4,$5,$6) returning id',
      [w,actor,leadId,kind,payload,activityId??null]));
    await db.query('insert into outbox(workspace_id,job_id) values($1,$2)',[w,job.id]);
    return job;
  };
  return key?requestOnce(db,w,actor,'job:'+kind,key,{leadId,payload,activityId},run):run();
}
