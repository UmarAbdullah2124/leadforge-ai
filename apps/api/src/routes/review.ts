import { createHash } from 'node:crypto';
import type { Router } from 'express';
import { z } from 'zod';
import { id,line,longText,proposedSchema,replyFields,type ConfirmedLead,type Draft,type Permission,type ReplyReview } from '@leadforge/shared';
import { first } from '../db';
import { audit,conflict,draftQuery,incomingReply,invalid,leadDetail,optOutQuote,required } from '../domain';
import { param,requestKey,staff,type Scoped } from '../http';
import { draftChoices,enqueueJob,type JobKind } from '../services/jobs';
import { approvedDelivery } from '../services/delivery';
import { ProviderRequestError } from '../provider-json';

const content=z.object({subject:line,body:longText.min(1)});
const field=z.enum(Object.keys(proposedSchema.shape) as [keyof typeof proposedSchema.shape,...(keyof typeof proposedSchema.shape)[]]);
type ReplyJob = NonNullable<ReplyReview['job']>;

function replyVersion(confirmed:ConfirmedLead) {
  return createHash('sha256').update(JSON.stringify(confirmed)).digest('hex');
}

export function reviewRoutes(router:Router,scope:Scoped) {
  router.post('/ai/qualify',scope(c=>{
    const input=z.object({leadId:id}).parse(c.req.body);
    return enqueueJob(c,requestKey(c.req),'qualify',input.leadId,{});
  },202));
  router.post('/ai/drafts',scope(c=>{
    const {leadId,...input}=draftChoices.extend({leadId:id}).parse(c.req.body);
    return enqueueJob(c,requestKey(c.req),'draft',leadId,input);
  },202));
  router.post('/activities/:id/reply-analysis',scope(async c=>{
    const activityId=param(c.req);
    const reply=required(await incomingReply(c.db,c.w,activityId),'Incoming message is unavailable.');
    return enqueueJob(c,requestKey(c.req),'reply_extract',reply.lead_id,{},activityId);
  },202));
  router.get('/activities/:id/reply-analysis',scope(async({db,w,req}):Promise<ReplyReview>=>{
    const activityId=param(req);
    const reply=required(await incomingReply(db,w,activityId),'Incoming message is unavailable.');
    const lead=required(await first<{confirmed:ConfirmedLead;status:string;permission:Permission}>(db,`
      select l.confirmed,l.status,c.permission from leads l
      join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id)
      where l.workspace_id=$1 and l.id=$2`,[w,reply.lead_id]));
    const job=await first<ReplyJob>(db,`select id,kind,state,result,error,attempts,retry_at from jobs
      where workspace_id=$1 and activity_id=$2 and lead_id=$3 order by (state<>'failed') desc,created_at desc,id desc limit 1`,[w,activityId,reply.lead_id]);
    const review=job&&await first<NonNullable<ReplyReview['review']>>(db,`select r.fields,p.name reviewer from reply_reviews r
      join profiles p on p.id=r.reviewer_id where r.workspace_id=$1 and r.job_id=$2`,[w,job.id]);
    return {job:job??null,confirmed:lead.confirmed,version:replyVersion(lead.confirmed),archived:lead.status==='Archived',
      review:review??null,permission:lead.permission,optOutQuote:optOutQuote(reply.body)};
  }));
  router.post('/activities/:id/opt-out',scope(async({db,w,actor,date,req})=>{
    z.object({confirmed:z.literal(true)}).parse(req.body);
    const activityId=param(req);
    const reply=required(await incomingReply(db,w,activityId),'Incoming message is unavailable.');
    if(!optOutQuote(reply.body)) invalid('This reply has no supported opt-out request.');
    const lead=required(await first<{contact_id:string}>(db,
      'select contact_id from leads where workspace_id=$1 and id=$2 for update',[w,reply.lead_id]));
    const contact=required(await first<{permission:Permission}>(db,
      'select permission from contacts where workspace_id=$1 and id=$2 for update',[w,lead.contact_id]));
    if(contact.permission!=='Opted out') {
      required(await first(db,"update contacts set permission='Opted out' where workspace_id=$1 and id=$2 returning id",[w,lead.contact_id]));
      await db.query(`insert into activities(workspace_id,lead_id,title,body,source,date,actor_id)
        values($1,$2,'Outreach opt-out confirmed','The contact requested no further outreach. Delivery is blocked.','Outreach opt-out',$3,$4)`,
        [w,reply.lead_id,date,actor]);
      await audit(db,w,actor,'Outreach opt-out confirmed',lead.contact_id,{activityId,leadId:reply.lead_id});
    }
    return {id:lead.contact_id,permission:'Opted out'};
  }));
  router.post('/activities/:id/reply-analysis/review',scope(async({db,w,actor,date,req})=>{
    const activityId=param(req);
    const input=z.object({jobId:id,version:z.string().regex(/^[a-f0-9]{64}$/),fields:z.array(z.enum(replyFields)).min(1).max(replyFields.length)}).parse(req.body);
    const reply=required(await incomingReply(db,w,activityId),'Incoming message is unavailable.');
    const lead=required(await first<{confirmed:ConfirmedLead;status:string}>(db,
      'select confirmed,status from leads where workspace_id=$1 and id=$2 for update',[w,reply.lead_id]));
    if(lead.status==='Archived') invalid('Restore this lead before saving reply updates.');
    const job=required(await first<Pick<ReplyJob,'id'|'result'>>(db,`select id,result from jobs
      where workspace_id=$1 and id=$2 and activity_id=$3 and lead_id=$4 and kind='reply_extract' and state='complete'`,[w,input.jobId,activityId,reply.lead_id]),
      'Completed reply analysis is unavailable.');
    const analysis=required(job.result?.analysis,'Completed reply analysis is unavailable.');
    const fields=replyFields.filter(key=>input.fields.includes(key));
    const saved=await first<{reviewer_id:string;fields:string[]}>(db,'select reviewer_id,fields from reply_reviews where workspace_id=$1 and job_id=$2',[w,job.id]);
    if(saved) {
      if(saved.reviewer_id===actor&&saved.fields.join(',')===fields.join(',')) return {id:reply.lead_id};
      conflict('This reply already has a saved review.');
    }
    if(input.version!==replyVersion(lead.confirmed)) conflict('The lead changed. Reopen the message to review the current values.');
    const confirmed={...lead.confirmed};
    for(const key of fields) {
      if(key==='budget') {
        if(!analysis.budget) invalid('This reply has no supported budget.');
        confirmed.budget=analysis.budget.amount;
        confirmed.budgetMax=analysis.budget.amount;
        confirmed.currency=analysis.budget.currency;
      } else {
        const value=analysis[key];
        if(value==null) invalid('Choose only fields with supporting quotes.');
        confirmed[key]=value;
      }
    }
    await db.query('update leads set confirmed=$3 where workspace_id=$1 and id=$2',[w,reply.lead_id,confirmed]);
    await db.query('insert into reply_reviews(workspace_id,job_id,reviewer_id,fields) values($1,$2,$3,$4)',[w,job.id,actor,fields]);
    await db.query("insert into activities(workspace_id,lead_id,title,body,source,date,actor_id) values($1,$2,'Reply reviewed',$3,'AI review',$4,$5)",
      [w,reply.lead_id,'Updated '+fields.join(', ')+'.',date,actor]);
    await audit(db,w,actor,'Reply reviewed',activityId,{jobId:job.id,fields});
    return {id:reply.lead_id};
  }));
  router.get('/jobs/:id',scope(async({db,w,req})=>required(await first(db,'select id,kind,state,result,error,attempts,retry_at from jobs where workspace_id=$1 and id=$2',[w,param(req)]))));
  router.post('/jobs/:id/retry',scope(async c=>{
    const jobId=param(c.req);
    const job=required(await first<{lead_id:string;kind:JobKind;payload:unknown;state:string;activity_id:string|null;retry_at:Date|null}>(c.db,
      'select lead_id,kind,payload,state,activity_id,retry_at from jobs where workspace_id=$1 and id=$2',[c.w,jobId]));
    if(job.state!=='failed') return conflict('Only failed jobs can be retried.');
    const wait=(job.retry_at?.getTime()??0)-Date.now();
    if(wait>0) throw new ProviderRequestError('PROVIDER_UNAVAILABLE','Wait until the AI provider retry window opens.',true,wait);
    return enqueueJob(c,'retry:'+jobId,job.kind,job.lead_id,job.payload,job.activity_id??undefined);
  },202));
  router.post('/leads/:id/review',scope(async({db,w,actor,date,req})=>{
    const leadId=param(req);
    required(await first(db,'select id from leads where workspace_id=$1 and id=$2 for update',[w,leadId]));
    const lead=await leadDetail(db,w,leadId);
    if(lead.status==='Archived') invalid('Restore this lead before recording a review.');
    const input=z.object({qualificationId:id,decisions:z.partialRecord(field,z.enum(['accept','reject'])),
      status:z.enum(['Qualified','Disqualified','New'])}).parse(req.body);
    const q=required(lead.qualification,'Run qualification first.');
    if(q.id!==input.qualificationId) return conflict('The qualification changed. Open the latest result.');
    if(q.reviewed_at) return conflict('This qualification already has a saved review. Run a new analysis to review again.');
    const accepted={...lead.confirmed};
    for(const key of field.options) {
      if(input.decisions[key]==='accept'&&q.result.proposed[key]!==null) Object.assign(accepted,{[key]:q.result.proposed[key]});
    }
    await db.query('update leads set confirmed=$3,status=$4 where workspace_id=$1 and id=$2',[w,leadId,accepted,input.status]);
    await db.query('update qualifications set reviewer_id=$3,decisions=$4,reviewed_at=now() where workspace_id=$1 and id=$2',[w,q.id,actor,input.decisions]);
    await db.query("insert into activities(workspace_id,lead_id,title,body,source,date,actor_id) values($1,$2,'Qualification reviewed',$3,'AI review',$4,$5)",
      [w,leadId,input.status+' · '+Object.entries(input.decisions).map(([key,decision])=>key+' '+decision).join(', '),date,actor]);
    await audit(db,w,actor,'Qualification reviewed',q.id,input);
    return {id:leadId};
  }));
  router.post('/leads/:id/override',scope(async({db,w,actor,req})=>{
    const input=z.object({qualificationId:id,score:z.number().int().min(0).max(100),reason:line}).parse(req.body);
    const leadId=param(req);
    required(await first(db,'select id from leads where workspace_id=$1 and id=$2 for update',[w,leadId]));
    const q=required((await leadDetail(db,w,leadId)).qualification,'Run qualification first.');
    if(q.id!==input.qualificationId) return conflict('The qualification changed. Open the latest result.');
    await db.query('update qualifications set override_score=$3,override_reason=$4 where workspace_id=$1 and id=$2',[w,q.id,input.score,input.reason]);
    await audit(db,w,actor,'Score overridden',q.id,{...input,previous:q.override_score??q.total});
    return {id:q.id};
  }));
  router.post('/leads/:id/drafts',scope(async({db,w,actor,req})=>{
    const input=content.merge(draftChoices).parse(req.body);
    const lead=await leadDetail(db,w,param(req));
    if(lead.status==='Archived') invalid('Restore this lead before drafting.');
    const draft=required(await first(db,'insert into drafts(workspace_id,lead_id,owner_id) values($1,$2,$3) returning id',[w,lead.id,actor]));
    const version=required(await first(db,`insert into draft_versions(workspace_id,draft_id,version,recipient,subject,body,purpose,tone,channel,provider)
      values($1,$2,1,$3,$4,$5,$6,$7,$8,'Manual') returning id`,[w,draft.id,lead.email,input.subject,input.body,input.purpose,input.tone,input.channel]));
    await audit(db,w,actor,'Manual draft created',version.id);
    return version;
  },201));
  router.get('/drafts/:id',scope(async({db,w,req})=>required(await first<Draft>(db,draftQuery+' and v.id=$2',[w,param(req)]))));
  router.patch('/drafts/:id',scope(async({db,w,actor,req})=>{
    const input=content.parse(req.body);
    const initial=required(await first<Draft>(db,draftQuery+' and v.id=$2',[w,param(req)]));
    required(await first(db,'select id from leads where workspace_id=$1 and id=$2 for update',[w,initial.lead_id]));
    const version=required(await first<Draft>(db,draftQuery+' and v.id=$2',[w,initial.id]));
    if(!version.latest) return conflict('Open the latest draft version before editing.');
    const lead=await leadDetail(db,w,version.lead_id);
    if(version.subject===input.subject&&version.body===input.body&&lead.email===version.recipient) return {id:version.id};
    const item=required(await first(db,`insert into draft_versions(workspace_id,draft_id,version,recipient,subject,body,purpose,tone,channel,provider,sources,knowledge_sources,knowledge_sufficient)
      select workspace_id,draft_id,version+1,$3,$4,$5,purpose,tone,channel,provider,sources,knowledge_sources,knowledge_sufficient
      from draft_versions where workspace_id=$1 and id=$2 returning id`,[w,version.id,lead.email,input.subject,input.body]));
    await audit(db,w,actor,'Draft version saved',item.id,{previous:version.id});
    return item;
  }));
  router.post('/actions/:id/approve',scope(async({db,w,actor,role,req})=>{
    staff(role);
    const input=z.object({recipient:z.string().email(),subject:line,version:z.number().int().positive()}).parse(req.body);
    const initial=required(await first<Draft>(db,draftQuery+' and v.id=$2',[w,param(req)]));
    required(await first(db,'select id from leads where workspace_id=$1 and id=$2 for update',[w,initial.lead_id]));
    const draft=required(await first<Draft>(db,draftQuery+' and v.id=$2',[w,initial.id]));
    if(!draft.latest||draft.version!==input.version||draft.recipient!==input.recipient||draft.subject!==input.subject) return conflict('This draft changed. Review the latest version.');
    const lead=await leadDetail(db,w,draft.lead_id);
    if(lead.email!==draft.recipient) return conflict('The lead email has changed. Save a new draft.');
    if(lead.status==='Archived'||lead.permission==='Opted out'||(draft.channel==='Email'&&draft.purpose!=='Proposal'&&lead.permission!=='Permitted')) {
      invalid('Confirm current outreach permission before approving this version.');
    }
    const approved=await db.query("insert into approvals(workspace_id,version_id,actor_id,action) values($1,$2,$3,'outreach') on conflict do nothing",[w,draft.id,actor]);
    if(approved.rowCount) await audit(db,w,actor,'Draft version approved',draft.id,{version:draft.version});
    return {id:draft.id};
  }));
  router.post('/actions/:id/deliver',scope(async c=>{
    const {db,w,actor,date,req}=c;
    staff(c.role);
    const input=z.object({recipient:z.string().email(),subject:line,version:z.number().int().positive(),confirmed:z.literal(true)}).parse(req.body);
    const {draft,lead}=await approvedDelivery(c,param(req),input);
    const delivery=await db.query("insert into deliveries(workspace_id,version_id,actor_id,status) values($1,$2,$3,'Simulated') on conflict do nothing",[w,draft.id,actor]);
    if(delivery.rowCount) {
      await db.query("insert into activities(workspace_id,lead_id,title,body,source,date,actor_id) values($1,$2,$3,$4,'Simulated delivery',$5,$6)",
        [w,lead.id,'Simulated · '+draft.subject,'Version '+draft.version+' · '+draft.recipient+'\n\n'+draft.body,date,actor]);
      await audit(db,w,actor,'Email delivery simulated',draft.id);
    }
    return {id:draft.id,status:'Simulated'};
  }));
}
