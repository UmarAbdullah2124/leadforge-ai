import { randomUUID } from 'node:crypto';
import { currency,id,type AssistantPipeline,type AssistantRecord,type Deal,type KnowledgePassage,type Lead } from '@leadforge/shared';
import { z } from 'zod';
import { first,rows } from '../db';
import { dealQuery,leadQuery,taskQuery } from '../domain';
import type { WorkspaceActor } from '../http';
import { knowledgeQuery,retrieveKnowledge } from '../knowledge';
import { portfolioGemini } from '../demo';

export interface ToolResult {
  answer: string;
  records: AssistantRecord[];
  pipeline?: AssistantPipeline[];
  knowledge?: KnowledgePassage[];
}

const empty=(answer:string):ToolResult=>({answer,records:[]});
export const leadRecord=(lead:Pick<Lead,'id'|'company'|'name'>):AssistantRecord=>
  ({kind:'lead',id:lead.id,label:lead.company+' · '+lead.name});
export const dealRecord=(deal:Pick<Deal,'id'|'title'>):AssistantRecord=>({kind:'deal',id:deal.id,label:deal.title});

const searchText=z.string().trim().min(2).max(150);
const leadSelector=z.strictObject({leadId:id.optional(),query:searchText.optional()})
  .refine(args=>Number(!!args.leadId)+Number(!!args.query)===1,'Provide one lead ID or search term.');
const contactSelector=z.strictObject({leadId:id.optional(),contactId:id.optional(),query:searchText.optional(),limit:z.number().int().min(1).max(6).default(4)})
  .refine(args=>Number(!!args.leadId)+Number(!!args.contactId)+Number(!!args.query)===1,'Provide one lead ID, contact ID, or search term.');
const listLimit=z.strictObject({limit:z.number().int().min(1).max(6).default(5)});

export async function findLead(c:WorkspaceActor,args:{leadId?:string;contactId?:string;query?:string}) {
  if(args.leadId) return first<Lead>(c.db,leadQuery+' and l.id=$2',[c.w,args.leadId]);
  if(args.contactId) return first<Lead>(c.db,leadQuery+' and c.id=$2',[c.w,args.contactId]);
  const matches=await rows<Lead&{exact:boolean}>(c.db,`
    select q.*,lower(q.company)=lower($2) or lower(q.name)=lower($2) or lower(d.title)=lower($2) exact
    from (${leadQuery}) q left join deals d on d.workspace_id=$1 and d.id=q.deal_id
    where position(lower($2) in lower(q.company))>0 or position(lower($2) in lower(q.name))>0
      or position(lower($2) in lower(d.title))>0 order by exact desc nulls last,q.id limit 2`,[c.w,args.query]);
  if(matches.length===1||matches[0]?.exact&&!matches[1]?.exact) return matches[0];
  return undefined;
}

function tool<S extends z.ZodType>(description:string,schema:S,run:(context:WorkspaceActor,args:z.output<S>,signal:AbortSignal)=>Promise<ToolResult>){
  return {description,schema,async execute(context:WorkspaceActor,input:unknown,signal:AbortSignal) {
    const args=schema.safeParse(input);
    if(!args.success) return {result:empty('The tool arguments were rejected.'),accepted:false};
    return {result:await run(context,args.data,signal),accepted:true};
  }};
}

export const assistantTools={
  list_priority_leads:tool('List scored high-priority visible prospects without a deal.',listLimit,async(c,{limit})=>{
    const leads=await rows<Lead>(c.db,`select * from (${leadQuery}) q where q.score>=75 and q.deal_id is null
      and q.status not in ('Archived','Disqualified') order by score desc,created_on desc,id limit $2`,[c.w,limit]);
    return {answer:leads.length?'High-priority prospects\n'+leads.map(lead=>`${lead.company} · ${lead.name} · Score ${lead.score}`).join('\n'):'There are no visible high-priority prospects without a deal.',
      records:leads.map(leadRecord)};
  }),
  list_overdue_tasks:tool('List visible incomplete tasks due before the current workspace date.',listLimit,async(c,{limit})=>{
    const tasks=await rows<{id:string;title:string;due:string}>(c.db,taskQuery+
      ' and t.completed_on is null and t.due<$2 order by t.due,t.id limit $3',[c.w,c.date,limit]);
    return {answer:tasks.length?'Overdue follow-ups\n'+tasks.map(task=>`${task.title} · Due ${task.due}`).join('\n'):'There are no visible overdue follow-ups.',
      records:tasks.map(task=>({kind:'task',id:task.id,label:task.title}))};
  }),
  get_lead_details:tool('Get one visible lead using a lead ID or a name, company, or related deal title search.',leadSelector,async(c,args)=>{
    const lead=await findLead(c,args);
    if(!lead) return empty('I could not identify one accessible lead. Use its exact company, contact name, or lead link.');
    const deal=lead.deal_id?await first<Deal>(c.db,dealQuery+' and d.id=$2',[c.w,lead.deal_id]):undefined;
    const {service,budget,currency,timeline}=lead.confirmed;
    const facts=[`${lead.company} · ${lead.name}`,`Lead status ${lead.status}`,`Outreach permission ${lead.permission}`,
      lead.score==null?null:`Score ${lead.score}`,service?`Service ${service}`:null,
      budget==null?null:`Budget ${currency??'Currency unconfirmed'} ${budget}`,
      timeline?`Timeline ${timeline}`:null,deal?`Deal ${deal.title} · ${deal.stage}`:null];
    return {answer:facts.filter(Boolean).join('\n'),records:[leadRecord(lead),...(deal?[dealRecord(deal)]:[])]};
  }),
  get_contact_activity:tool('Read recent interactions on a visible lead by lead ID, contact ID, or name search.',contactSelector,async(c,{limit,...selector})=>{
    const lead=await findLead(c,selector);
    if(!lead) return empty('I could not identify one accessible lead for this contact.');
    const activity=await rows<{title:string;date:string;excerpt:string}>(c.db,`select title,date::text,left(body,220) excerpt
      from activities where workspace_id=$1 and lead_id=$2 order by date desc,occurred_at desc,id limit $3`,[c.w,lead.id,limit]);
    return {answer:activity.length?`Recent activity for ${lead.company}\n`+activity.map(item=>`${item.date} · ${item.title}\n“${item.excerpt}”`).join('\n')
      :`No activity is recorded for ${lead.company}.`,records:[leadRecord(lead)]};
  }),
  get_pipeline_summary:tool('Get exact current pipeline totals by currency and stage. Can filter to an ISO currency code.',z.strictObject({currency:currency.optional()}),async(c,args)=>{
    const totals=await rows<AssistantPipeline>(c.db,`with stage_totals as (
      select currency,stage,count(*)::int count,sum(amount) amount from deals
      where workspace_id=$1 and ($2::text is null or currency=$2)
      group by currency,stage
    )
    select currency,coalesce(sum(count) filter (where stage not in ('Won','Lost')),0)::int "openCount",
      coalesce(sum(amount) filter (where stage not in ('Won','Lost')),0)::numeric(30,2)::text "openAmount",
      coalesce(sum(amount) filter (where stage='Won'),0)::numeric(30,2)::text "wonAmount",
      jsonb_agg(jsonb_build_object('stage',stage,'count',count,'amount',amount::text) order by stage) stages
    from stage_totals group by currency order by currency limit 10`,[c.w,args.currency??null]);
    return {answer:totals.length?'Current pipeline by currency and stage\n'+totals.map(row=>[
      `${row.currency} ${row.openAmount} open across ${row.openCount} deals · ${row.currency} ${row.wonAmount} won`,
      ...row.stages.map(stage=>`${stage.stage} · ${stage.count} deals · ${row.currency} ${stage.amount}`),
    ].join('\n')).join('\n\n'):'There are no visible deals for this pipeline summary.',
    pipeline:totals,records:totals.length?[{kind:'pipeline',id:'pipeline',label:'Deal pipeline'}]:[]};
  }),
  search_knowledge:tool('Find authorized workspace document passages for a question.',z.strictObject({query:z.string().trim().min(2).max(400)}),async(c,{query},signal)=>{
    const parameters=await knowledgeQuery(query,signal,{w:c.w,actor:c.actor});
    signal.throwIfAborted();
    return {answer:parameters.warning??'',records:[],knowledge:await retrieveKnowledge(c.db,c.w,c.actor,parameters)};
  }),
};

export const maxToolCalls=5;
export const toolDefinitions=Object.entries(assistantTools).map(([name,{description,schema}])=>({
  type:'function',function:{name,description,parameters:z.toJSONSchema(schema,{io:'input'})},
}));

export function toolTurn(c:WorkspaceActor,signal:AbortSignal,portfolioQuestion?:string) {
  const results:ToolResult[]=[];
  const trace:{id:string;tool:string;accepted:boolean}[]=[];
  return {results,trace,async execute(name:string,input:unknown) {
    signal.throwIfAborted();
    if(trace.length>=maxToolCalls) return empty('The tool call limit has been reached.');
    const entry={id:randomUUID(),tool:Object.hasOwn(assistantTools,name)?name:'unknown',accepted:false};
    trace.push(entry);
    if(entry.tool==='unknown') return empty('The requested tool is unavailable.');
    if(portfolioGemini&&name==='search_knowledge') {
      if(!portfolioQuestion||!assistantTools.search_knowledge.schema.safeParse(input).success) return empty('Choose a prepared knowledge question.');
      input={query:portfolioQuestion};
    }
    const {result,accepted}=await assistantTools[name as keyof typeof assistantTools].execute(c,input,signal);
    signal.throwIfAborted();
    entry.accepted=accepted;
    if(accepted) results.push(result);
    return result;
  }};
}
