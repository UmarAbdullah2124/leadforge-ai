import type { AssistantAction,AssistantRecord,AssistantTurn,KnowledgePassage,Role } from '@leadforge/shared';
import { first,rows } from '../db';
import { ApiError,required } from '../domain';
import type { WorkspaceActor } from '../http';
import { groundedAnswer,knowledgeSourceId } from '../knowledge';
import { actionView,prepareAction,saveAction,type Proposal } from './actions';
import { livePlan,requestedAction,samplePlan } from './planner';
import { portfolioGemini } from '../demo';
import { portfolioKnowledgeQuestion } from '../portfolio-ai';
import { toolTurn } from './tools';

type Reply=Omit<AssistantTurn,'id'|'question'|'action'>;
type SavedReply=Reply&{role:Role;pipelineScope?:string};
interface HistoryRow {
  id:string;question:string;reply:SavedReply;
  action_id:string|null;preview:Omit<AssistantAction,'id'|'state'|'result'>|null;
  state:AssistantAction['state']|null;result:AssistantAction['result'];
}

async function pipelineScope(c:WorkspaceActor) {
  return (await first<{scope:string}>(c.db,`select md5(coalesce(string_agg(id::text,',' order by id),'')) scope
    from deals where workspace_id=$1`,[c.w]))!.scope;
}

async function readHistory(c:WorkspaceActor,limit:number,turnId?:string):Promise<AssistantTurn[]> {
  const history=await rows<HistoryRow>(c.db,`select t.id,t.question,t.reply,a.id action_id,a.preview,a.state,a.result
    from assistant_turns t left join assistant_actions a on (a.workspace_id,a.turn_id,a.actor_id)=(t.workspace_id,t.id,t.actor_id)
    where t.workspace_id=$1 and t.actor_id=$2 and ($4::uuid is null or t.id=$4)
    order by t.created_at desc,t.id desc limit $3`,[c.w,c.actor,limit,turnId??null]);
  const refs=history.flatMap(row=>[...row.reply.records,
    ...(row.preview?.target?[row.preview.target]:[]),
    ...(row.result&&row.result.kind!=='draft_job'?[row.result]:[])]);
  const docs=history.flatMap(row=>row.reply.citations);
  const visibleRecords=refs.length?await rows<{key:string}>(c.db,`
    select 'lead:'||id key from leads where workspace_id=$1 and id=any($2::uuid[])
    union all select 'deal:'||id from deals where workspace_id=$1 and id=any($3::uuid[])
    union all select 'task:'||id from tasks where workspace_id=$1 and id=any($4::uuid[])`,
    [c.w,...(['lead','deal','task'] as const).map(kind=>refs.filter(ref=>ref.kind===kind).map(ref=>ref.id))]):[];
  const visibleDocs=docs.length?await rows<{key:string}>(c.db,`
    select c.document_id||':'||c.part||':'||coalesce(c.content_hash,'') key from document_chunks c
    join jsonb_to_recordset($2::jsonb) ref("documentId" uuid,part int,revision text)
      on (ref."documentId",ref.part)=(c.document_id,c.part) and ref.revision is not distinct from c.content_hash
    where c.workspace_id=$1`,[c.w,JSON.stringify(docs.map(({documentId,part,revision})=>({documentId,part,revision})))]):[];
  const recordKeys=new Set(visibleRecords.map(item=>item.key));
  const documentKeys=new Set(visibleDocs.map(item=>item.key));
  const isVisible=(ref:AssistantRecord)=>ref.kind==='pipeline'||recordKeys.has(ref.kind+':'+ref.id);
  const currentScope=history.some(row=>row.reply.pipelineScope!==undefined)?await pipelineScope(c):undefined;
  return history.map(row=>{
    const {role,pipelineScope:previousScope,...reply}=row.reply;
    const lostAccess=reply.records.some(ref=>!isVisible(ref))||reply.citations.some(doc=>!documentKeys.has(knowledgeSourceId(doc)+':'+(doc.revision??'')))
      || (!!reply.pipeline.length&&(role!==c.role||(previousScope!==undefined&&previousScope!==currentScope)));
    const preview=row.preview;
    const {result}=row;
    const action=row.action_id&&row.state&&preview&&(!preview.target||isVisible(preview.target))&&
      (!result||result.kind==='draft_job'||isVisible(result))?actionView({id:row.action_id,preview,state:row.state,result}):null;
    return {id:row.id,question:row.question,action,...(lostAccess?{
      provider:reply.provider,answer:'Some sources for this answer are no longer available. Ask again for current results.',
      sufficient:false,records:[],citations:[],pipeline:[],
    }:reply)};
  });
}

export async function assistantHistory(c:WorkspaceActor) {
  return (await readHistory(c,20)).reverse();
}

export async function assistantTurn(c:WorkspaceActor,turnId:string) {
  return required((await readHistory(c,1,turnId))[0],'This review is unavailable for your account.');
}

export async function workflowSuggestion(c:WorkspaceActor,ruleName:string,proposal:Proposal) {
  const item=await prepareAction(c,proposal);
  const reply:SavedReply={role:c.role,provider:'Workflow automation',sufficient:true,
    answer:'Review the suggested change to verify it against the triggering record.',records:item.preview.target?[item.preview.target]:[],citations:[],pipeline:[]};
  const turn=required(await first<{id:string}>(c.db,`insert into assistant_turns(workspace_id,actor_id,question,reply,trace)
    values($1,$2,$3,$4,'[]') returning id`,[c.w,c.actor,'Workflow · '+ruleName,reply]));
  await saveAction(c,turn.id,item);
  return turn.id;
}

export async function answerAssistant(c:WorkspaceActor,question:string):Promise<AssistantTurn> {
  const {db,w,actor}=c;
  await db.query("set local statement_timeout='4s'");
  await db.query('select pg_advisory_xact_lock(hashtextextended($1,8))',[w+actor]);
  if((await db.query(`select 1 from assistant_turns where workspace_id=$1 and actor_id=$2
    and created_at>now()-interval '1 hour' limit 30`,[w,actor])).rowCount!>=30) {
    throw new ApiError(429,'QUOTA','The hourly assistant allowance has been reached.');
  }
  const history=await readHistory(c,5);
  const focused=history.map(turn=>turn.records.filter(item=>item.kind==='lead')).find(items=>items.length===1)?.[0];
  const signal=AbortSignal.timeout(28000);
  const tools=toolTurn(c,signal,portfolioGemini?portfolioKnowledgeQuestion(question):undefined);
  let plan;
  try {
    plan=process.env.AI_PROVIDER==='live'?await livePlan(question,tools,c.date,signal,focused,portfolioGemini?w:undefined)
      :await samplePlan(question,tools,c.date,focused);
    signal.throwIfAborted();
  } catch(error) {
    if(signal.aborted||(error as {code?:string}).code==='57014') throw new ApiError(504,'TIMEOUT','The assistant timed out. Try a shorter request.');
    throw error;
  }

  let prepared:Awaited<ReturnType<typeof prepareAction>>|undefined;
  let message=plan.message;
  if(plan.proposal) {
    try { prepared=await prepareAction(c,plan.proposal); message='Review the suggested action below before making any changes.'; }
    catch(error) {
      if(!(error instanceof ApiError)||![404,409,422].includes(error.status)) throw error;
      message=error.message;
    }
  }
  const passages=[...new Map(tools.results.flatMap(result=>result.knowledge??[]).map(doc=>[knowledgeSourceId(doc),doc])).values()].slice(0,5);
  const accessible=passages.length?await rows<{key:string}>(db,`select c.document_id||':'||c.part||':'||coalesce(c.content_hash,'') key
    from document_chunks c join jsonb_to_recordset($2::jsonb) ref("documentId" uuid,part int,revision text)
      on (ref."documentId",ref.part)=(c.document_id,c.part) and ref.revision is not distinct from c.content_hash
    where c.workspace_id=$1`,[w,JSON.stringify(passages.map(({documentId,part,revision})=>({documentId,part,revision})))]):[];
  const available=new Set(accessible.map(item=>item.key));
  const knowledge=groundedAnswer(question,passages.filter((doc:KnowledgePassage)=>available.has(knowledgeSourceId(doc)+':'+(doc.revision??''))),plan.quotes,plan.provider);
  const records=[...new Map(tools.results.flatMap(result=>result.records).map(ref=>[ref.kind+':'+ref.id,ref])).values()];
  const pipeline=[...new Map(tools.results.flatMap(result=>result.pipeline??[]).map(row=>[row.currency,row])).values()];
  const answerLines=[message,...tools.results.map(result=>result.answer)];
  if(tools.results.some(result=>result.knowledge)||!answerLines.some(Boolean)) answerLines.push(knowledge.answer);
  if(requestedAction(question)&&!prepared&&!message) answerLines.unshift('Specify the record and the change you want to review.');
  const reply:Reply={answer:[...new Set(answerLines.filter(Boolean))].join('\n\n').slice(0,8500),
    sufficient:!!(records.length||knowledge.sufficient||prepared),provider:plan.provider,citations:knowledge.citations,records,pipeline};
  const saved:SavedReply={...reply,role:c.role,...(pipeline.length&&c.role==='representative'?{pipelineScope:await pipelineScope(c)}:{})};
  const turn=required(await first<{id:string}>(db,`insert into assistant_turns(workspace_id,actor_id,question,reply,trace)
    values($1,$2,$3,$4,$5) returning id`,[w,actor,question,saved,JSON.stringify(tools.trace)]));
  const action=prepared?await saveAction(c,turn.id,prepared):null;
  return {...reply,id:turn.id,question,action};
}
