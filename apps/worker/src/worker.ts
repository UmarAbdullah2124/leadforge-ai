import 'dotenv/config';
import { DelayedError, Queue, UnrecoverableError, Worker, type Job as QueueJob } from 'bullmq';
import Redis from 'ioredis';
import { z } from 'zod';
import { calculateScore,type Lead,type Activity } from '@leadforge/shared';
import { first,meterPool,pool,rows,transaction } from '../../api/src/db';
import { assertHostedRuntime,publicDemo } from '../../api/src/demo';
import { ApiError,audit,incomingReply,leadQuery,replyRequestsProposal } from '../../api/src/domain';
import { knowledgeQuery,knowledgeSourceId,retrieveKnowledge } from '../../api/src/knowledge';
import { ProviderRequestError,providerRetryDelay } from '../../api/src/provider-json';
import { withSingleProviderAttempt } from '../../api/src/provider-request';
import { closeProviderCoordination } from '../../api/src/provider-coordination';
import { processDocuments } from './documents';
import { pendingAutomationWork,processAutomation } from './automation';
import { processGoogleJob,scheduleGoogleSync } from './google';
import { draft,extractReply,qualify,type Input } from './providers';
import { trackAi } from '../../api/src/services/ai-usage';
import { errorCode,logEvent } from '../../api/src/telemetry';
import { eraseWorkspaceStep,workingWorkspace } from '../../api/src/services/lifecycle';
import { closeDemoPool,expirePublicDemo } from '../../api/src/services/public-demo';
import { localDemo } from '../../api/src/auth';

assertHostedRuntime('worker');
const colocated=publicDemo&&process.env.PORTFOLIO_COLOCATED==='true';
const redisUrl=process.env.REDIS_URL||'redis://127.0.0.1:56379';
const dispatchConnection=new Redis(redisUrl,{maxRetriesPerRequest:1,...(colocated?{commandTimeout:3000}:{})});
const workerConnection=new Redis(redisUrl,{maxRetriesPerRequest:null});
const queueName='leadforge-ai';
const queue=new Queue(queueName,{connection:dispatchConnection});
const envelope=z.object({workspaceId:z.uuid(),id:z.uuid()});
interface JobRow { id:string; lead_id:string; activity_id:string|null; actor_id:string; kind:'qualify'|'draft'|'reply_extract'; state:string;
  payload:Record<string,string>; demo:boolean; actor:string; attempts:number; retry_at:Date|null }
const maxJobAttempts=3;
const suppressedDraft=(job:JobRow,lead:Lead)=>job.kind==='draft'&&!!job.payload.automationActionId&&lead.permission==='Opted out';
async function eligible(db:Parameters<Parameters<typeof transaction>[0]>[0],w:string,job:JobRow) {
  return first<Lead>(db,leadQuery+` and l.id=$2 and l.status<>'Archived' and exists (
    select 1 from memberships m where m.workspace_id=$1 and m.user_id=$3 and (m.role in ('owner','manager') or l.owner_id=$3)
  )`,[w,job.lead_id,job.actor_id]);
}
async function delayJob(record:QueueJob,retryAt:Date,token?:string):Promise<never> {
  await record.moveToDelayed(retryAt.getTime(),token);
  throw new DelayedError();
}

async function processJob(record:QueueJob,token?:string) {
  const {workspaceId:w,id}=envelope.parse(record.data);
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
  if(prepared.retryAt) await delayJob(record,prepared.retryAt,token);
  const {job,reply,input}=prepared;
  if(!job||!input) return;
  try {
    const choices={purpose:job.payload.purpose||'Follow-up',tone:job.payload.tone||'Professional',channel:job.payload.channel||'Email'};
    const search=job.kind==='draft'?await transaction(async db=>await workingWorkspace(db,w)?
      knowledgeQuery([input.lead.confirmed.service,input.lead.brief].filter(Boolean).join(' ').slice(0,400),undefined,{w,reference:id}):null):null;
    const knowledge=search?await transaction(db=>retrieveKnowledge(db,w,job.actor_id,search,true)):[];
    const result=await transaction(async db=>{
      if(!await workingWorkspace(db,w)||!await eligible(db,w,job)) return null;
      return trackAi({w,reference:id},job.kind,async()=>{
        if(process.env.NODE_ENV==='test'&&process.env.SOAK_SAMPLE_FAULTS==='true'&&process.env.AI_PROVIDER==='sample'&&
          record.attemptsMade===0&&(w===process.env.SOAK_FAULT_WORKSPACE||id.startsWith('0'))) throw new Error('Synthetic sample provider timeout');
        return withSingleProviderAttempt(async()=>reply?extractReply(reply.body):
          job.kind==='qualify'?qualify(input):draft(input,choices,job.actor,knowledge));
      });
    });
    if(!result) {
      await transaction(db=>db.query("update jobs set state='failed',error='Workspace or lead access changed.' where workspace_id=$1 and id=$2 and state='running'",[w,id]));
      return;
    }
    await transaction(async db=>{
      if(!await workingWorkspace(db,w)) return;
      const current=await first<{state:string}>(db,'select state from jobs where workspace_id=$1 and id=$2 for update',[w,id]);
      if(current?.state!=='running') return;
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
    const quota=error instanceof ApiError&&error.status===429;
    const failure=error instanceof ProviderRequestError?error:undefined;
    const attempt=job.attempts+1;
    const delay=failure?.retryable?providerRetryDelay(attempt,failure):0;
    const final=quota||attempt>=maxJobAttempts||!!(failure&&(!failure.retryable||delay>300000));
    const waiting=final?failure?.retryAfterMs??0:delay;
    const retryAt=waiting>0?new Date(Date.now()+waiting):null;
    const message=quota?error.message:failure?.message??'AI could not complete this request. Retry or use manual editing.';
    await transaction(async db=>{
      await db.query("update jobs set state=$3,error=$4,retry_at=$5,updated_at=now() where workspace_id=$1 and id=$2 and state='running'",
        [w,id,final?'failed':'queued',message,retryAt]);
      if(final) await db.query("insert into ai_usage(workspace_id,job_id,provider,state) values($1,$2,$3,'failed') on conflict do nothing",[w,id,process.env.AI_PROVIDER||'sample']);
    });
    if(failure) logEvent(final?'ai_job_provider_failed':'ai_job_provider_retry',{
      job_id:id,attempt,code:failure.code,retry_at:retryAt?.toISOString(),
    });
    if(!final&&retryAt) await delayJob(record,retryAt,token);
    if(final) throw new UnrecoverableError(message);
    throw error;
  }
}
const worker=new Worker(queueName,processJob,{connection:workerConnection,concurrency:colocated?1:3});
worker.on('error',error=>logEvent('worker_error',{code:errorCode(error)}));
worker.on('failed',job=>logEvent('ai_job_failed',{job_id:job?.id,queue_attempts:job?.attemptsMade}));
worker.on('completed',job=>logEvent('ai_job_finished',{job_id:job.id,latency_ms:Date.now()-(job.processedOn||Date.now())}));
async function dispatch() {
  try {
    await transaction(async db=>{
      const pending=await rows<{workspace_id:string;job_id:string;dispatched_at:Date|null}>(db,`select o.workspace_id,o.job_id,o.dispatched_at
        from outbox o join jobs j on (j.workspace_id,j.id)=(o.workspace_id,o.job_id) join workspaces w on w.id=o.workspace_id
        where w.deleting_at is null and (w.public_demo_expires_at is null or w.public_demo_expires_at>now())
          and j.state in ('queued','running') and (j.retry_at is null or j.retry_at<=now()) and (o.dispatched_at is null or
          (o.dispatched_at<now()-interval '2 minutes' and j.updated_at<now()-interval '2 minutes'))
        order by o.dispatched_at nulls first limit 20 for update of o skip locked`);
      for(const event of pending) {
        const prev=event.dispatched_at?await queue.getJob(event.job_id):undefined;
        if(!prev) await queue.add('process',{workspaceId:event.workspace_id,id:event.job_id},{jobId:event.job_id,attempts:maxJobAttempts,
          backoff:{type:'exponential',delay:1000,jitter:.25},
          removeOnComplete:colocated?{age:3600,count:200}:{age:86400},
          removeOnFail:colocated?{age:86400,count:100}:{age:604800}});
        else if(await prev.isFailed()) await prev.retry('failed');
        else if(await prev.isCompleted()) await prev.retry('completed');
        await db.query('update outbox set dispatched_at=now() where workspace_id=$1 and job_id=$2',[event.workspace_id,event.job_id]);
      }
    });
  } catch(error) {logEvent('outbox_dispatch_error',{code:errorCode(error)});}
}
let dispatchWork:Promise<void>|undefined;
function pollOutbox() {dispatchWork??=dispatch().finally(()=>{dispatchWork=undefined;});}
const timer=setInterval(pollOutbox,600);
const extensionTimer=setInterval(()=>void processAutomation(),1000);
let documentWork:Promise<void>|undefined;
function pollDocuments() {
  documentWork ??= processDocuments()
    .catch(error=>logEvent('document_worker_error',{code:errorCode(error)}))
    .finally(()=>{documentWork=undefined;});
}
const documentTimer=setInterval(pollDocuments,1000);
let erasureWork:Promise<void>|undefined;
const erasureTimer=localDemo?setInterval(()=>{
  erasureWork??=transaction(eraseWorkspaceStep).catch(error=>logEvent('workspace_erasure_error',{code:errorCode(error)}))
    .finally(()=>{erasureWork=undefined;});
},1000):undefined;
let demoCleanup:Promise<void>|undefined;
const demoTimer=publicDemo?setInterval(()=>{
  demoCleanup??=expirePublicDemo().catch(error=>logEvent('demo_cleanup_error',{code:errorCode(error)}))
    .finally(()=>{demoCleanup=undefined;});
},5000):undefined;
let googleWork:Promise<void>|undefined;
function pollGoogle() {
  googleWork ??= (async()=>{if(!await processGoogleJob()) await scheduleGoogleSync();})()
    .catch(error=>logEvent('google_worker_error',{code:errorCode(error)}))
    .finally(()=>{googleWork=undefined;});
}
const googleTimer=setInterval(pollGoogle,1000);
pollDocuments();
void processAutomation();
pollOutbox();
logEvent('worker_started');
async function stop() {
  clearInterval(timer);
  clearInterval(extensionTimer);
  clearInterval(documentTimer);
  clearInterval(erasureTimer);
  clearInterval(demoTimer);
  clearInterval(googleTimer);
  await documentWork;
  await erasureWork;
  await demoCleanup;
  await googleWork;
  await dispatchWork;
  await pendingAutomationWork();
  await worker.close();
  await queue.close();
  dispatchConnection.disconnect();
  workerConnection.disconnect();
  closeProviderCoordination();
  await Promise.all([pool.end(),meterPool.end(),closeDemoPool()]);
}
process.once('SIGINT',()=>void stop());
process.once('SIGTERM',()=>void stop());
