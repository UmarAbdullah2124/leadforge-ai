import { amount,currency,day,email,id,line,longText,permissions,priorities,probabilities,stages,statuses,type Deal,type Lead } from '@leadforge/shared';
import { z } from 'zod';
import { first } from '../db';
import { audit,conflict,dealQuery,invalid,leadQuery,required,terminal } from '../domain';
import { validOwner,type WorkspaceActor } from '../http';
import { lockStageConfig,stageConfig } from './analytics';

const replyNote=z.string().trim().min(1).max(500).nullable();
export const leadPatch=z.object({name:line,title:line.nullable(),email,permission:z.enum(permissions),expectedPermission:z.enum(permissions),
  brief:longText,owner:id,status:z.enum(statuses),service:line.nullable(),budget:amount.nullable(),currency:currency.nullable(),
  timeline:replyNote,requirements:replyNote,objections:replyNote}).partial();
export const taskInput=z.object({title:line,priority:z.enum(priorities),due:day,leadId:id.optional(),dealId:id.optional(),owner:id.optional()});
export const stageInput=z.object({stage:z.enum(stages),version:z.number().int().positive(),reason:line.optional()});

export async function updateLead(c:WorkspaceActor,leadId:string,input:z.infer<typeof leadPatch>) {
  const {db,w,actor}=c;
  if(input.email) await db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[w]);
  required(await first(db,'select id from leads where workspace_id=$1 and id=$2 for update',[w,leadId]));
  const lead=required(await first<Lead>(db,leadQuery+' and l.id=$2',[w,leadId]));
  const ownerId=input.owner?await validOwner(c,input.owner):lead.owner_id;
  const updated=await db.query(`update contacts set name=coalesce($3,name),email=coalesce($4,email),
    title=case when $5::boolean then $6::text else title end,permission=coalesce($7,permission)
    where workspace_id=$1 and id=$2 and ($8::text is null or permission=$8)`,
    [w,lead.contact_id,input.name??null,input.email??null,input.title!==undefined,input.title??null,input.permission??null,input.expectedPermission??null]);
  if(!updated.rowCount) {
    if(input.expectedPermission) conflict('Outreach permission changed. Review the current permission before continuing.');
    return required<{id:string}>(undefined);
  }
  const confirmed={...lead.confirmed};
  for(const field of ['service','budget','currency','timeline','requirements','objections'] as const) {
    if(field in input) Object.assign(confirmed,{[field]:input[field]});
  }
  await db.query('update leads set owner_id=$3,status=$4,brief=$5,confirmed=$6 where workspace_id=$1 and id=$2',
    [w,lead.id,ownerId,input.status??lead.status,input.brief??lead.brief,confirmed]);
  if(ownerId!==lead.owner_id) await db.query('update deals set owner_id=$3 where workspace_id=$1 and lead_id=$2',[w,lead.id,ownerId]);
  await audit(db,w,actor,'Lead edited',lead.id,input);
  return {id:lead.id};
}

export function validateStageChange(from:Deal['stage'],to:Deal['stage'],reason?:string) {
  if(from!==to&&(terminal(to)||terminal(from))&&!reason) invalid('A reason is required to close or reopen a deal.');
}

export async function moveDealStage(c:WorkspaceActor,dealId:string,input:z.infer<typeof stageInput>) {
  const {db,w,actor,date}=c;
  await lockStageConfig(db,w);
  const deal=required(await first<Deal>(db,dealQuery+' and d.id=$2 for update of d',[w,dealId]));
  if(input.version!==deal.version) conflict('This deal moved since you opened it. The board has been refreshed.');
  if(input.stage===deal.stage) return {id:deal.id,version:deal.version};
  validateStageChange(deal.stage,input.stage,input.reason);
  const defaults=required(await stageConfig(db,w)).stage_probabilities;
  const probability=input.stage==='Won'||input.stage==='Lost'?probabilities[input.stage]:defaults[input.stage];
  await db.query(`update deals set stage=$3,probability=$4,stage_entered=$5,closed_on=$6,reason=$7,version=version+1,probability_overridden=false
    where workspace_id=$1 and id=$2`,[w,deal.id,input.stage,probability,date,terminal(input.stage)?date:null,input.reason||null]);
  await db.query('insert into deal_history(workspace_id,deal_id,from_stage,stage,actor_id,moved_on,reason) values($1,$2,$3,$4,$5,$6,$7)',
    [w,deal.id,deal.stage,input.stage,actor,date,input.reason||null]);
  await audit(db,w,actor,'Deal stage changed',deal.id,{from:deal.stage,to:input.stage,reason:input.reason});
  return {id:deal.id,version:deal.version+1};
}

export async function createTask(c:WorkspaceActor,input:z.infer<typeof taskInput>,automationDepth=0) {
  const {db,w,actor,date}=c;
  const ownerId=await validOwner(c,input.owner);
  if(input.leadId&&input.dealId) invalid('Link the task to one lead or deal.');
  if(input.leadId) required(await first(db,'select 1 from leads where workspace_id=$1 and id=$2',[w,input.leadId]));
  if(input.dealId) required(await first(db,'select 1 from deals where workspace_id=$1 and id=$2',[w,input.dealId]));
  const task=required(await first<{id:string}>(db,`insert into tasks(workspace_id,lead_id,deal_id,owner_id,title,priority,due,created_on,automation_depth)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,[w,input.leadId||null,input.dealId||null,ownerId,input.title,input.priority,input.due,date,automationDepth]));
  await audit(db,w,actor,'Task created',task.id);
  return task;
}
