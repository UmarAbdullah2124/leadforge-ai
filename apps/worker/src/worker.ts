import 'dotenv/config';
import { DelayedError, Queue, UnrecoverableError, Worker, type Job as QueueJob } from 'bullmq';
import Redis from 'ioredis';
import { meterPool,pool,rows,transaction } from '../../api/src/db';
import { assertHostedRuntime,publicDemo } from '../../api/src/demo';
import { closeProviderCoordination } from '../../api/src/provider-coordination';
import { maxJobAttempts,runAiJob,TerminalJobError } from './ai-job';
import { processDocuments } from './documents';
import { pendingAutomationWork,processAutomation } from './automation';
import { processGoogleJob,scheduleGoogleSync } from './google';
import { errorCode,logEvent } from '../../api/src/telemetry';
import { eraseWorkspaceStep } from '../../api/src/services/lifecycle';
import { closeDemoPool,expirePublicDemo } from '../../api/src/services/public-demo';
import { localDemo } from '../../api/src/auth';

assertHostedRuntime('worker');
const colocated=publicDemo&&process.env.PORTFOLIO_COLOCATED==='true';
const redisUrl=process.env.REDIS_URL||'redis://127.0.0.1:56379';
const dispatchConnection=new Redis(redisUrl,{maxRetriesPerRequest:1,...(colocated?{commandTimeout:3000}:{})});
const workerConnection=new Redis(redisUrl,{maxRetriesPerRequest:null});
const queueName='leadforge-ai';
const queue=new Queue(queueName,{connection:dispatchConnection});
async function processJob(record:QueueJob,token?:string) {
  try {
    const retryAt=await runAiJob(record.data,record.attemptsMade);
    if(retryAt) {
      await record.moveToDelayed(retryAt.getTime(),token);
      throw new DelayedError();
    }
  } catch(error) {
    if(error instanceof TerminalJobError) throw new UnrecoverableError(error.message);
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
    .then(()=>{})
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
