import { z } from 'zod';
import { calculateScore,purposes,tones,channels,type Lead,type Activity } from '@leadforge/shared';
import { first,rows,transaction } from '../../api/src/db';
import { ApiError,audit,incomingReply,leadQuery,replyRequestsProposal } from '../../api/src/domain';
import { knowledgeQuery,knowledgeSourceId,retrieveKnowledge } from '../../api/src/knowledge';
import { ProviderRequestError,providerRetryDelay } from '../../api/src/provider-json';
import { withSingleProviderAttempt } from '../../api/src/provider-request';
import { workingWorkspace } from '../../api/src/services/lifecycle';
import { trackAi } from '../../api/src/services/ai-usage';
import { logEvent } from '../../api/src/telemetry';
import { draft,extractReply,qualify,type Input } from './providers';
import { portfolioGemini } from '../../api/src/demo';
import { portfolioDraftQuery,portfolioLead,portfolioReply,portfolioReplyId } from '../../api/src/portfolio-ai';

const envelope=z.object({workspaceId:z.uuid(),id:z.uuid()});
interface JobRow { id:string; lead_id:string; activity_id:string|null; actor_id:string; kind:'qualify'|'draft'|'reply_extract'; state:string;
  payload:Record<string,string>; demo:boolean; actor:string; attempts:number; retry_at:Date|null }
export const maxJobAttempts=3;
const suppressedDraft=(job:JobRow,lead:Lead)=>job.kind==='draft'&&!!job.payload.automationActionId&&lead.permission==='Opted out';
async function eligible(db:Parameters<Parameters<typeof transaction>[0]>[0],w:string,job:JobRow) {
  return first<Lead>(db,leadQuery+` and l.id=$2 and l.status<>'Archived' and exists (
    select 1 from memberships m where m.workspace_id=$1 and m.user_id=$3 and (m.role in ('owner','manager') or l.owner_id=$3)
  )`,[w,job.lead_id,job.actor_id]);
}
export class TerminalJobError extends Error {}

export async function runAiJob(data:unknown,attemptsMade:number,serverless=false):Promise<Date|undefined> {
  const {workspaceId:w,id}=envelope.parse(data);
  const prepared=await transaction(async db=>{
    if(!await workingWorkspace(db,w)) return null;
    const job=await first<JobRow>(db,`select j.*,p.name actor,(ws.demo_date is not null) demo from jobs j join profiles p on p.id=j.actor_id
      join workspaces ws on ws.id=j.workspace_id where j.workspace_id=$1 and j.id=$2 for update of j`,[w,id]);
    if(!job||job.state==='complete'||job.state==='failed') return null;
    if(job.retry_at&&job.retry_at.getTime()>Date.now()) return {retryAt:job.retry_at};
    if(job.attempts>=maxJobAttempts) {
      await db.query("update jobs set state='failed',retry_at=null,error='AI processing exhausted its attempts. Retry the job.',updated_at=now() where workspace_id=$1 and id=$2",[w,id]);
      return null;
    }
    const lead=await eligible(db,w,job);
    if(!lead) {
      await db.query("update jobs set state='failed',error='Workspace or lead access changed.',updated_at=now() where workspace_id=$1 and id=$2",[w,id]);
      return null;
    }
    if(suppressedDraft(job,lead)) {
      await db.query("update jobs set state='failed',error='The contact opted out. Automated drafting was stopped.',updated_at=now() where workspace_id=$1 and id=$2",[w,id]);
      return null;
    }
    const reply=job.activity_id?await incomingReply(db,w,job.activity_id):undefined;
    if(job.kind==='reply_extract'&&reply?.lead_id!==lead.id) {
      await db.query("update jobs set state='failed',error='The incoming message is unavailable.',updated_at=now() where workspace_id=$1 and id=$2",[w,id]);
      return null;
    }
    await db.query("update jobs set state='running',attempts=attempts+1,retry_at=null,error=null,updated_at=now() where workspace_id=$1 and id=$2",[w,id]);
    const activities=reply?[]:await rows<Activity>(db,"select id,lead_id,title,body,source,source_ref,date::text from activities where workspace_id=$1 and lead_id=$2 and source not in ('AI review','Simulated delivery','Outreach opt-out') order by date desc limit 20",[w,lead.id]);
    return {job,reply,input:{lead,activities,demo:job.demo} satisfies Input};
  });
  if(!prepared) return;
  if(prepared.retryAt) return prepared.retryAt;
  const {job,reply,input}=prepared;
  if(!job||!input) return;
  try {
    const choices={purpose:purposes.find(value=>value===job.payload.purpose)??'Follow-up',
      tone:tones.find(value=>value===job.payload.tone)??'Professional',channel:channels.find(value=>value===job.payload.channel)??'Email'};
    if(portfolioGemini&&reply&&(job.activity_id!==portfolioReplyId(w)||reply.body!==portfolioReply.body))
      throw new ApiError(422,'PORTFOLIO_FIXTURES_ONLY','Choose the prepared fictional incoming message to analyze with Gemini.');
    const providerInput=portfolioGemini&&!reply?portfolioLead(w,input.lead):input;
    const search=job.kind==='draft'?await transaction(async db=>await workingWorkspace(db,w)?
      knowledgeQuery(portfolioGemini?portfolioDraftQuery:[input.lead.confirmed.service,input.lead.brief].filter(Boolean).join(' ').slice(0,400),undefined,{w,reference:id}):null):null;
    const knowledge=search?await transaction(db=>retrieveKnowledge(db,w,job.actor_id,search,true)):[];
    const result=await transaction(async db=>{
      if(!await workingWorkspace(db,w)||!await eligible(db,w,job)) return null;
      return trackAi({w,reference:id},job.kind,async()=>{
        if(process.env.NODE_ENV==='test'&&process.env.SOAK_SAMPLE_FAULTS==='true'&&process.env.AI_PROVIDER==='sample'&&
          attemptsMade===0&&(w===process.env.SOAK_FAULT_WORKSPACE||id.startsWith('0'))) throw new Error('Synthetic sample provider timeout');
        return withSingleProviderAttempt(async()=>reply?extractReply(portfolioGemini?portfolioReply.body:reply.body):
          job.kind==='qualify'?qualify(providerInput):draft(providerInput,choices,portfolioGemini?'Demo Visitor':job.actor,knowledge));
      });
    });
    if(!result) {
      await transaction(db=>db.query("update jobs set state='failed',error='Workspace or lead access changed.' where workspace_id=$1 and id=$2 and state='running' and attempts=$3",[w,id,job.attempts+1]));
      return;
    }
    await transaction(async db=>{
      if(!await workingWorkspace(db,w)) return;
      const current=await first<{state:string;attempts:number}>(db,'select state,attempts from jobs where workspace_id=$1 and id=$2 for update',[w,id]);
      if(current?.state!=='running'||current.attempts!==job.attempts+1) return;
      if(job.kind==='qualify'||job.payload.automationActionId) {
        await db.query('select id from leads where workspace_id=$1 and id=$2 for update',[w,job.lead_id]);
      }
      if(job.payload.automationActionId) {
        await db.query('select c.id from contacts c join leads l on (l.workspace_id,l.contact_id)=(c.workspace_id,c.id) where l.workspace_id=$1 and l.id=$2 for share of c',[w,job.lead_id]);
      }
      const lead=await eligible(db,w,job);
      if(!lead) {
        await db.query("update jobs set state='failed',error='Workspace or lead access changed.',updated_at=now() where workspace_id=$1 and id=$2",[w,id]);
        return;
      }
      if(suppressedDraft(job,lead)) {
        await db.query("update jobs set state='failed',error='The contact opted out. Automated drafting was stopped.',updated_at=now() where workspace_id=$1 and id=$2",[w,id]);
        return;
      }
      if(!reply&&(lead.brief!==input.lead.brief||lead.email!==input.lead.email||JSON.stringify(lead.confirmed)!==JSON.stringify(input.lead.confirmed))) {
        await db.query("update jobs set state='failed',error='The lead changed during processing. Run the job again for the latest information.',updated_at=now() where workspace_id=$1 and id=$2",[w,id]);
        return;
      }
      if('values' in result) {
        await db.query('insert into qualifications(workspace_id,id,lead_id,result,total) values($1,$2,$3,$4,$5)',[w,id,lead.id,result,calculateScore(result.values,result.evidence).total]);
      } else if('subject' in result) {
        const knowledgeIds=new Set(knowledge.map(knowledgeSourceId));
        const cited=knowledge.filter(source=>result.sources.includes(knowledgeSourceId(source)));
        if (knowledge.length && search) {
          const current=await retrieveKnowledge(db,w,job.actor_id,search,true);
          if (knowledge.some(source=>!current.some(item=>knowledgeSourceId(item)===knowledgeSourceId(source)&&item.revision===source.revision))) {
            await db.query("update jobs set state='failed',error='The knowledge sources changed. Run the draft again.',updated_at=now() where workspace_id=$1 and id=$2",[w,id]);
            return;
          }
        }
        await db.query('insert into drafts(workspace_id,id,lead_id,owner_id) values($1,$2,$3,$4)',[w,id,lead.id,job.actor_id]);
        await db.query(`insert into draft_versions(workspace_id,id,draft_id,version,recipient,subject,body,purpose,tone,channel,provider,sources,knowledge_sources,knowledge_sufficient)
          values($1,$2,$2,1,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
          [w,id,lead.email,result.subject,result.body,choices.purpose,choices.tone,choices.channel,result.provider,
            JSON.stringify(result.sources.filter(source=>!knowledgeIds.has(source))),
            JSON.stringify(cited.map(({documentId,part,revision})=>({documentId,part,revision}))),cited.length>0]);
      }
      const output='requirements' in result?{id,analysis:{...result,proposalRequested:!!reply&&replyRequestsProposal(reply.body)}}:{id};
      await db.query("update jobs set state='complete',result=$3,error=null,updated_at=now() where workspace_id=$1 and id=$2",[w,id,output]);
      await db.query("insert into ai_usage(workspace_id,job_id,provider,state) values($1,$2,$3,'complete') on conflict do nothing",[w,id,result.provider]);
      const action=job.kind==='qualify'?'Qualification generated':job.kind==='draft'?'Draft generated':'Reply analyzed';
      await audit(db,w,job.actor_id,action,id,{provider:result.provider,activityId:job.activity_id??undefined});
    });
  } catch(error) {
    const terminal=error instanceof ApiError&&(error.status===429||error.code==='PORTFOLIO_FIXTURES_ONLY');
    const failure=error instanceof ProviderRequestError?error:undefined;
    const attempt=job.attempts+1;
    const delay=failure?.retryable?providerRetryDelay(attempt,failure):serverless?1000*2**(attempt-1):0;
    const final=terminal||attempt>=maxJobAttempts||!!(failure&&(!failure.retryable||delay>300000));
    const waiting=final?failure?.retryAfterMs??0:delay;
    const retryAt=waiting>0?new Date(Date.now()+waiting):null;
    const message=terminal?error.message:failure?.message??'AI could not complete this request. Retry or use manual editing.';
    await transaction(async db=>{
      const changed=await db.query("update jobs set state=$3,error=$4,retry_at=$5,updated_at=now() where workspace_id=$1 and id=$2 and state='running' and attempts=$6",
        [w,id,final?'failed':'queued',message,retryAt,attempt]);
      if(final&&changed.rowCount) await db.query("insert into ai_usage(workspace_id,job_id,provider,state) values($1,$2,$3,'failed') on conflict do nothing",[w,id,process.env.AI_PROVIDER||'sample']);
    });
    if(failure) logEvent(final?'ai_job_provider_failed':'ai_job_provider_retry',{
      job_id:id,attempt,code:failure.code,retry_at:retryAt?.toISOString(),
    });
    if(!final&&retryAt) return retryAt;
    if(final) throw new TerminalJobError(message);
    throw error;
  }
}
