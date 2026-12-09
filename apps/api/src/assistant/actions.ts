import { id,line,stages,tones,type AssistantAction,type Deal,type Lead } from '@leadforge/shared';
import { z } from 'zod';
import { first } from '../db';
import { audit,conflict,dealQuery,invalid,leadQuery,required } from '../domain';
import type { WorkspaceActor } from '../http';
import { createTask,leadPatch,moveDealStage,taskInput,updateLead,validateStageChange } from '../services/crm-actions';
import { enqueueJob } from '../services/jobs';
import { dealRecord,leadRecord } from './tools';

const editFields=leadPatch.pick({name:true,title:true,service:true,budget:true,currency:true,timeline:true,requirements:true,objections:true})
  .strict().refine(fields=>Object.keys(fields).length>0,'Choose at least one supported lead field.');
export const assistantProposal=z.discriminatedUnion('kind',[
  taskInput.omit({owner:true}).extend({kind:z.literal('create_task')}).strict()
    .refine(input=>!(input.leadId&&input.dealId),'Link the task to one lead or deal.'),
  z.strictObject({kind:z.literal('update_lead'),leadId:id,fields:editFields}),
  z.strictObject({kind:z.literal('move_deal'),dealId:id,stage:z.enum(stages),reason:line.optional()}),
  z.strictObject({kind:z.literal('generate_draft'),leadId:id,purpose:z.enum(['Follow-up','Introduction','Proposal']),tone:z.enum(tones).default('Professional')}),
]);
export type Proposal=z.output<typeof assistantProposal>;
type ActionPreview=Pick<AssistantAction,'kind'|'title'|'target'|'fields'>;
interface ActionRow {
  id:string; proposal:unknown; preview:ActionPreview; snapshot:string|null; state:AssistantAction['state']; result:AssistantAction['result'];
}
export function actionView(row:Pick<ActionRow,'id'|'preview'|'state'|'result'>):AssistantAction {
  return {...row.preview,id:row.id,state:row.state,result:row.result};
}

async function leadSnapshot(c:WorkspaceActor,leadId:string,lock=false) {
  const {db,w}=c;
  if(lock) {
    const lead=required(await first<{contact_id:string}>(db,
      'select contact_id from leads where workspace_id=$1 and id=$2 for update',[w,leadId]));
    required(await first(db,'select id from contacts where workspace_id=$1 and id=$2 for update',[w,lead.contact_id]));
  }
  // PostgreSQL row revisions cover changes through the CRM, worker, and directory.
  const result=required(await first<Lead&{revision:string}>(db,`
    select details.*,l.xmin::text||':'||c.xmin::text revision from (${leadQuery}) details
    join leads l on l.workspace_id=$1 and l.id=details.id
    join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id) where details.id=$2`,[w,leadId]));
  if(result.status==='Archived') invalid('Restore the lead before proposing or confirming this action.');
  return result;
}
const display=(value:unknown)=>value==null?'Unspecified':String(value);
const editableLabels={name:'Contact name',title:'Title',service:'Requested service',budget:'Budget',currency:'Currency',
  timeline:'Timeline',requirements:'Requirements',objections:'Objections'};

async function proposalSnapshot(c:WorkspaceActor,proposal:Proposal):Promise<{snapshot:string|null;preview:ActionPreview}> {
  const lead='leadId' in proposal&&proposal.leadId?await leadSnapshot(c,proposal.leadId):null;
  const deal='dealId' in proposal&&proposal.dealId?required(await first<Deal>(c.db,dealQuery+' and d.id=$2',[c.w,proposal.dealId])):null;
  const target=deal?dealRecord(deal):lead?leadRecord(lead):null;
  const snapshot=deal?String(deal.version):lead?.revision??null;
  let title:string;
  let fields:ActionPreview['fields'];
  switch(proposal.kind) {
    case 'create_task':
      title='Create follow-up task';
      fields=[{label:'Task',value:proposal.title},{label:'Due',value:proposal.due},{label:'Priority',value:proposal.priority},{label:'Assignee',value:'You'}];
      break;
    case 'update_lead': {
      const current=required(lead);
      title='Update lead details';
      fields=(Object.keys(proposal.fields) as (keyof typeof proposal.fields)[]).map(key=>({
        label:editableLabels[key],value:display(proposal.fields[key]),
        previous:display(key==='name'||key==='title'?current[key]:current.confirmed[key]),
      }));
      if(fields.every(field=>field.value===field.previous)) invalid('The suggested values already match the lead.');
      break;
    }
    case 'move_deal': {
      const current=required(deal);
      if(current.stage===proposal.stage) invalid('The deal is already in that stage.');
      validateStageChange(current.stage,proposal.stage,proposal.reason);
      title='Move deal stage';
      fields=[{label:'Stage',previous:current.stage,value:proposal.stage},
        ...(proposal.reason?[{label:'Reason',value:proposal.reason}]:[])];
      break;
    }
    case 'generate_draft':
      title=proposal.purpose==='Proposal'?'Generate proposal draft':'Generate outreach draft';
      fields=[{label:'Purpose',value:proposal.purpose},{label:'Tone',value:proposal.tone},{label:'Channel',value:'Email draft'}];
      break;
  }
  return {snapshot,preview:{kind:proposal.kind,title,target,fields}};
}

export async function prepareAction(c:WorkspaceActor,proposal:Proposal) {
  return {...await proposalSnapshot(c,proposal),proposal};
}

export async function saveAction(c:WorkspaceActor,turnId:string,item:Awaited<ReturnType<typeof prepareAction>>) {
  const row=required(await first<Pick<ActionRow,'id'|'preview'|'state'|'result'>>(c.db,`
    insert into assistant_actions(workspace_id,turn_id,actor_id,proposal,preview,snapshot) values($1,$2,$3,$4,$5,$6)
    returning id,preview,state,result`,[c.w,turnId,c.actor,item.proposal,item.preview,item.snapshot]));
  return actionView(row);
}

const decisions=z.discriminatedUnion('decision',[
  z.strictObject({decision:z.literal('confirm'),confirmed:z.literal(true)}),
  z.strictObject({decision:z.literal('reject')}),
]);

async function execute(c:WorkspaceActor,item:ActionRow,proposal:Proposal):Promise<NonNullable<AssistantAction['result']>> {
  if('leadId' in proposal&&proposal.leadId) {
    const lead=await leadSnapshot(c,proposal.leadId,true);
    if(lead.revision!==item.snapshot) conflict('The lead changed after review. Ask for a new suggestion.');
  }
  switch(proposal.kind) {
    case 'create_task': {
      if(proposal.dealId) {
        const deal=required(await first<{version:number}>(c.db,'select version from deals where workspace_id=$1 and id=$2 for update',[c.w,proposal.dealId]));
        if(String(deal.version)!==item.snapshot) conflict('The deal changed after review. Ask for a new suggestion.');
      }
      const task=await createTask(c,proposal);
      return {kind:'task',id:task.id,label:proposal.title};
    }
    case 'update_lead': {
      const lead=await updateLead(c,proposal.leadId,proposal.fields);
      return {kind:'lead',id:lead.id,label:item.preview.target?.label??'Updated lead'};
    }
    case 'move_deal': {
      const deal=await moveDealStage(c,proposal.dealId,{version:Number(item.snapshot),stage:proposal.stage,reason:proposal.reason});
      return {kind:'deal',id:deal.id,label:item.preview.target?.label??'Updated deal'};
    }
    case 'generate_draft': {
      const job=await enqueueJob(c,undefined,'draft',proposal.leadId,{purpose:proposal.purpose,tone:proposal.tone,channel:'Email'});
      return {kind:'draft_job',id:job.id,leadId:proposal.leadId};
    }
  }
}

export async function decideAction(c:WorkspaceActor,id:string,input:unknown) {
  const {decision}=decisions.parse(input);
  const {db,w,actor}=c;
  const row=required(await first<ActionRow>(db,`select id,proposal,preview,snapshot,state,result from assistant_actions
    where workspace_id=$1 and actor_id=$2 and id=$3 for update`,[w,actor,id]),'This suggestion is unavailable.');
  if(row.state!=='pending') {
    if((row.state==='confirmed'&&decision==='confirm')||(row.state==='rejected'&&decision==='reject')) return {id,state:row.state};
    conflict('This suggestion already has a decision.');
  }
  if(decision==='reject') {
    await db.query("update assistant_actions set state='rejected',decided_at=now() where workspace_id=$1 and id=$2",[w,id]);
    await audit(db,w,actor,'Assistant suggestion rejected',id,{kind:row.preview.kind});
    return {id,state:'rejected'};
  }
  const result=await execute(c,row,assistantProposal.parse(row.proposal));
  await db.query("update assistant_actions set state='confirmed',result=$3,decided_at=now() where workspace_id=$1 and id=$2",[w,id,result]);
  await audit(db,w,actor,'Assistant suggestion confirmed',id,{kind:row.preview.kind,resultId:result.id});
  return {id,state:'confirmed'};
}
