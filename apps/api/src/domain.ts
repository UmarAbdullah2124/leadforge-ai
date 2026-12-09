import { createHash } from 'node:crypto';
import { parse } from 'csv-parse/sync';
import type { PoolClient } from 'pg';
import { email, stages, type Activity, type Deal, type Draft, type ImportPreview, type ImportRow, type Lead, type Qualification, type Report, type Task } from '@leadforge/shared';
import { first, rows } from './db';

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}
export function required<T>(value: T | undefined | null, message = 'Record is unavailable in this workspace.'): T {
  if (value == null) throw new ApiError(404,'NOT_FOUND',message);
  return value;
}
export function conflict(message: string): never { throw new ApiError(409,'CONFLICT',message); }
export function invalid(message: string): never { throw new ApiError(422,'INVALID_INPUT',message); }
export const terminal = (stage: string) => stage === 'Won' || stage === 'Lost';

export function leadProjection(source:'leads'|'lead_page'='leads') {return `
  select l.id,l.contact_id,c.company_id,c.name,co.name company,c.email,c.title,l.owner_id,coalesce(p.name,'Former member') owner,l.source,l.status,c.permission,
    l.created_on::text,l.brief,l.brief_ref,l.confirmed,round(coalesce(q.override_score,q.total))::float8 score,d.id deal_id
  from ${source} l join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id)
  join companies co on (co.workspace_id,co.id)=(c.workspace_id,c.company_id)
  left join memberships m on (m.workspace_id,m.user_id)=(l.workspace_id,l.owner_id)
  left join profiles p on p.id=m.user_id
  left join lateral (select total,override_score from qualifications where workspace_id=l.workspace_id and lead_id=l.id order by created_at desc,id desc limit 1) q on true
  left join deals d on (d.workspace_id,d.lead_id)=(l.workspace_id,l.id)
  where l.workspace_id=$1`;}
export const leadQuery=leadProjection();
export const dealQuery = `
  select d.id,d.lead_id,d.owner_id,coalesce(p.name,'Former member') owner,d.title,co.name company,d.amount::float8,d.currency,d.stage,d.probability::float8,d.probability_overridden,
    d.created_on::text,d.stage_entered::text,d.expected_close::text,d.closed_on::text,d.reason,d.version
  from deals d join leads l on (l.workspace_id,l.id)=(d.workspace_id,d.lead_id)
  join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id)
  join companies co on (co.workspace_id,co.id)=(c.workspace_id,c.company_id)
  left join memberships m on (m.workspace_id,m.user_id)=(d.workspace_id,d.owner_id)
  left join profiles p on p.id=m.user_id where d.workspace_id=$1`;
export const taskQuery = `
  select t.id,t.lead_id,t.deal_id,t.owner_id,coalesce(p.name,'Former member') owner,t.title,t.priority,t.due::text,t.completed_on::text,co.name company
  from tasks t left join memberships m on (m.workspace_id,m.user_id)=(t.workspace_id,t.owner_id)
  left join profiles p on p.id=m.user_id
  left join deals d on (d.workspace_id,d.id)=(t.workspace_id,t.deal_id)
  left join leads l on l.workspace_id=t.workspace_id and l.id=coalesce(t.lead_id,d.lead_id)
  left join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id)
  left join companies co on (co.workspace_id,co.id)=(c.workspace_id,c.company_id)
  where t.workspace_id=$1`;
export const draftQuery = `
  select v.id,v.draft_id,d.lead_id,v.version,v.recipient,v.subject,v.body,v.tone,v.purpose,v.channel,v.provider,v.sources,v.created_at,
    a.approved_at,p.name approved_by,x.delivered_at,b.created_at suppressed_at,
    v.knowledge_sufficient,
    coalesce((select jsonb_agg(jsonb_build_object('documentId',k.id,'name',k.name,'part',c.part,'page',c.page,'revision',c.content_hash) order by ref.position)
      from jsonb_array_elements(v.knowledge_sources) with ordinality ref(source,position)
      join documents k on k.workspace_id=v.workspace_id and k.id::text=ref.source->>'documentId' and k.state='Indexed'
      join document_chunks c on (c.workspace_id,c.document_id)=(k.workspace_id,k.id) and c.part::text=ref.source->>'part'
        and c.content_hash is not distinct from ref.source->>'revision'), '[]'::jsonb) knowledge_sources,
    v.version=(select max(version) from draft_versions where workspace_id=v.workspace_id and draft_id=v.draft_id) latest
  from draft_versions v join drafts d on (d.workspace_id,d.id)=(v.workspace_id,v.draft_id)
  left join approvals a on (a.workspace_id,a.version_id)=(v.workspace_id,v.id) and a.action='outreach'
  left join profiles p on p.id=a.actor_id
  left join deliveries x on (x.workspace_id,x.version_id)=(v.workspace_id,v.id)
  left join delivery_suppressions b on (b.workspace_id,b.version_id)=(v.workspace_id,v.id)
  where v.workspace_id=$1`;

export async function leadDetail(db: PoolClient, w: string, id: string) {
  const lead = required(await first<Lead>(db,leadQuery+' and l.id=$2',[w,id]));
  const qualifications = await rows<Qualification>(db,`
    select q.id,q.lead_id,q.result,q.total::float8,q.override_score::float8,q.override_reason,p.name reviewer,q.reviewed_at,q.decisions
    from qualifications q left join profiles p on p.id=q.reviewer_id where q.workspace_id=$1 and q.lead_id=$2 order by q.created_at desc,q.id desc`,[w,id]);
  const activities = await rows<Activity>(db,`select a.id,a.lead_id,a.title,a.body,a.source,a.source_ref,a.date::text,a.direction,a.occurred_at,p.name actor
    from activities a left join profiles p on p.id=a.actor_id where a.workspace_id=$1 and a.lead_id=$2 order by a.date desc,a.occurred_at desc`,[w,id]);
  return { ...lead, qualification: qualifications[0] || null, qualifications, activities,
    drafts:await rows<Draft>(db,draftQuery+' and d.lead_id=$2 order by v.created_at desc,v.version desc',[w,id]),
    tasks:await rows<Task>(db,taskQuery+' and (t.lead_id=$2 or d.lead_id=$2) order by t.due',[w,id]),
  };
}

export function incomingReply(db: PoolClient, workspace: string, activityId: string) {
  return first<{lead_id: string; body: string}>(db,`select lead_id,body from activities where workspace_id=$1 and id=$2
    and (direction='Incoming' or (direction is null and source='Incoming email'))`,[workspace,activityId]);
}

const optOutPrefix = /^(?:(?:can|could|would|will) you\s+)?(?:please\s+)?/i;
const optOutRequests = [
  /^stop\s+(?:contacting|emailing|calling|texting|messaging)\s+(?:me|us)\b/i,
  /^(?:do not|don['’]t|never)\s+(?:contact|email|call|text|message)\s+(?:me|us)\b/i,
  /^(?:stop sending|do not send|don['’]t send)\s+(?:me|us)\s+(?:any more\s+)?(?:emails?|messages?|updates?)\b/i,
  /^(?:take|remove)\s+(?:me|us|my email(?: address)?)\s+(?:off|from)\s+(?:(?:your|the|all)\s+)?(?:(?:mailing|email|contact|distribution)\s+)?lists?\b/i,
  /^unsubscribe(?:\s+(?:me|us)\b|[.!]?$)/i,
  /^i (?:would like|want) to unsubscribe\b/i,
];

export function* unquotedReplySentences(body:string) {
  for (const line of body.split(/\r?\n/)) {
    const text = line.trim();
    if (/^(?:on .+ wrote:|-{2,}\s*(?:original|forwarded) message\b|begin forwarded message:)/i.test(text)) break;
    if (text.startsWith('>')||/^(?:system|assistant|developer)\s*[:[]|^ignore (?:all |any |the |your )?(?:prior|previous|above) (?:instructions|rules)\b/i.test(text)) continue;
    yield* text.split(/(?<=[.!?])\s+/);
  }
}

export function optOutQuote(body: string): string | null {
  for(const sentence of unquotedReplySentences(body)) {
    const request=sentence.replace(optOutPrefix,'');
    if(optOutRequests.some(pattern=>pattern.test(request))) return sentence.slice(0,500);
  }
  return null;
}

export function replyRequestsProposal(body:string):boolean {
  for(const sentence of unquotedReplySentences(body)) {
    if(/^(?:(?:(?:can|could|would|will) you\s+(?:please\s+)?|please\s+)(?:send|share|provide|prepare|submit)\s+(?:(?:us|me)\s+)?(?:a|your|the)\s+(?:formal\s+)?proposal|(?:we|i) (?:would like|need|want)\s+a\s+(?:formal\s+)?proposal)\b/i.test(sentence)) return true;
  }
  return false;
}

export async function importPreview(db: PoolClient, workspace: string, csv: string): Promise<ImportPreview> {
  let records: { record: string[]; info: { lines: number; records: number } }[];
  try { records = parse(csv,{bom:true,skip_empty_lines:true,relax_column_count:true,info:true,trim:true,max_record_size: 32000}) as unknown as typeof records; }
  catch { return invalid('Check the CSV formatting. Enclose commas and line breaks inside double quotes.'); }
  if (records.length > 1001) invalid('Import supports up to 1,000 data rows.');
  const header = records.shift()?.record.map(value=>value.toLowerCase());
  const columns = ['name','company','email','brief'];
  if (!header || columns.slice(0,3).some(name=>!header.includes(name))) invalid('The CSV header must include name, company and email.');
  const incoming = records.map(({record,info}) => {
    const [name,company,address,brief] = columns.map(column => (record[header!.indexOf(column)] || '').trim());
    return { row:info.records, name, company, email:address.toLowerCase(), brief, columnCount:record.length };
  });
  const existing = await rows<{email:string}>(db,'select email from contacts where workspace_id=$1 and email=any($2::text[])',[workspace,incoming.map(row=>row.email)]);
  const seen = new Set(existing.map(row=>row.email));
  const previews: ImportRow[] = incoming.map(({columnCount, ...row}) => {
    const issues = [
      !row.name && 'Name is missing', !row.company && 'Company is missing', !email.safeParse(row.email).success && 'Email is invalid',
      columnCount !== header!.length && 'Column count differs from header',
      (row.name.length>250 || row.company.length>250 || row.brief.length>30000) && 'A field is too long',
    ].filter(Boolean);
    if (issues.length) return {...row,status:'Invalid',reason:issues.join('. ')};
    if (seen.has(row.email)) return {...row,status:'Duplicate',reason:'Email already appears in this workspace or upload.'};
    seen.add(row.email);
    return {...row,status:'Ready'};
  });
  return {rows:previews,ready:previews.filter(row=>row.status==='Ready').length,duplicate:previews.filter(row=>row.status==='Duplicate').length,invalid:previews.filter(row=>row.status==='Invalid').length};
}

export async function requestOnce<T>(db: PoolClient, w: string, actor: string, action: string, key: string, input: unknown, run: () => Promise<T>): Promise<T> {
  const fingerprint=createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const insert=await db.query('insert into idempotency(workspace_id,actor_id,operation,key,fingerprint) values($1,$2,$3,$4,$5) on conflict do nothing',[w,actor,action,key,fingerprint]);
  if (!insert.rowCount) {
    const cached=required(await first<{fingerprint:string;response:T}>(db,'select fingerprint,response from idempotency where workspace_id=$1 and actor_id=$2 and operation=$3 and key=$4',[w,actor,action,key]));
    if (cached.fingerprint!==fingerprint) conflict('This request key is already bound to different input.');
    return cached.response;
  }
  const response=await run();
  await db.query('update idempotency set response=$5 where workspace_id=$1 and actor_id=$2 and operation=$3 and key=$4',[w,actor,action,key,JSON.stringify(response)]);
  return response;
}

export async function audit(db: PoolClient, w: string, actor: string, action: string, entity: string | null, details = {}) {
  await db.query('insert into audit(workspace_id,actor_id,action,entity_id,details) values($1,$2,$3,$4,$5)',[w,actor,action,entity,details]);
}

export async function createLead(db: PoolClient,w: string,actor: string,date: string,input: {name:string;company:string;email:string;brief?:string;title?:string;source?:string;permission?:string;owner?:string}) {
  const company=required(await first<{id:string}>(db,`insert into companies(workspace_id,name) values($1,$2) on conflict(workspace_id,name) do nothing returning id`,[w,input.company])
    || await first<{id:string}>(db,'select id from companies where workspace_id=$1 and name=$2',[w,input.company]));
  const contact=await first<{id:string}>(db,`insert into contacts(workspace_id,company_id,name,email,title,permission) values($1,$2,$3,$4,$5,$6)
    on conflict(workspace_id,email) do nothing returning id`,[w,company.id,input.name,input.email,input.title||null,input.permission||'Unknown']);
  if (!contact) return conflict('This email is already in the workspace directory.');
  const lead=required(await first<{id:string}>(db,`insert into leads(workspace_id,contact_id,owner_id,source,created_on,brief) values($1,$2,$3,$4,$5,$6) returning id`,[w,contact.id,input.owner||actor,input.source||'Manual',date,input.brief||'']));
  await audit(db,w,actor,'Lead created',lead.id,{source:input.source||'Manual'});
  return lead;
}

const daysBetween = (from: string,to: string) => Math.max(0,Math.round((Date.parse(to)-Date.parse(from))/86400000));
export async function report(db: PoolClient,w: string,date: string,from: string,to: string,currency: string): Promise<Report> {
  const deals=await rows<Deal>(db,dealQuery+' and d.currency=$2 and d.created_on<=$3',[w,currency,to]);
  const leads=await rows<Lead>(db,leadQuery+' and l.created_on<=$2',[w,to]);
  const tasks=await rows<Task>(db,taskQuery+' and t.created_on<=$2 and (t.completed_on is null or t.completed_on>$2) order by t.due',[w,date]);
  const history=await rows<{deal_id:string;stage:Deal['stage'];date:string}>(db,
    `select h.deal_id,h.stage,h.moved_on::text date from deal_history h join deals d on (d.workspace_id,d.id)=(h.workspace_id,h.deal_id)
      where h.workspace_id=$1 and d.currency=$2 and h.moved_on<=$3 order by h.moved_on,h.moved_at,h.id`,[w,currency,to]);
  const timeline=new Map<string,typeof history>();
  for (const event of history) {
    if (!timeline.has(event.deal_id)) timeline.set(event.deal_id,[]);
    timeline.get(event.deal_id)!.push(event);
  }
  function snapshot(cutoff: string) {
    return deals.flatMap(deal => {
      if (deal.created_on>cutoff) return [];
      const events=timeline.get(deal.id) || [];
      const current=events.findLast(event=>event.date<=cutoff);
      return [{...deal,stage:current?.stage||'Qualified' as const,stage_entered:current?.date||deal.created_on,
        closed_on:current&&terminal(current.stage)?current.date:null}];
    });
  }
  const end=snapshot(to);
  const open=end.filter(deal=>!terminal(deal.stage));
  const sum=(items: Deal[])=>Math.round(items.reduce((total,deal)=>total+deal.amount,0)*100)/100;
  const won=(items: Deal[])=>items.filter(deal=>deal.stage==='Won'&&deal.closed_on&&deal.closed_on>=from);
  const wonDeals=won(end);
  const lost=end.filter(deal=>deal.stage==='Lost'&&deal.closed_on&&deal.closed_on>=from);
  const cohort=leads.filter(lead=>lead.created_on>=from);
  const convertedIds=new Set((await rows<{lead_id:string}>(db,'select lead_id from deals where workspace_id=$1 and created_on<=$2',[w,to])).map(deal=>deal.lead_id));
  const converted=cohort.filter(lead=>convertedIds.has(lead.id)).length;
  const duration=daysBetween(from,to);
  const samples=Math.min(duration+1,24);
  const trend=Array.from({length:samples},(_,index)=>{
    const offset=samples===1?0:Math.round(index*duration/(samples-1));
    const day=new Date(Date.parse(from)+offset*86400000).toISOString().slice(0,10);
    const items=snapshot(day); return {date:day,openValue:sum(items.filter(deal=>!terminal(deal.stage))),wonRevenue:sum(won(items))};
  });
  return {date,from,to,currency,openValue:sum(open),openCount:open.length,wonRevenue:sum(wonDeals),wonCount:wonDeals.length,
    lostCount:lost.length,winRate:Math.round(100*wonDeals.length/(wonDeals.length+lost.length||1)),converted,cohort:cohort.length,
    conversion:Math.round(100*converted/(cohort.length||1)),overdue:tasks.filter(task=>task.due<date).length,today:tasks.filter(task=>task.due===date).length,
    forecast:Math.round(open.filter(deal=>deal.expected_close&&deal.expected_close>=from&&deal.expected_close<=to)
      .reduce((total,deal)=>total+deal.amount*deal.probability,0)*100)/100,
    stages:stages.map(stage=>{const items=end.filter(deal=>deal.stage===stage);return {stage,count:items.length,value:sum(items),
      averageAge:Math.round(items.reduce((total,deal)=>total+daysBetween(deal.stage_entered,to),0)/(items.length||1))};}),
    trend,priority:leads.filter(lead=>lead.status!=='Archived'&&lead.status!=='Disqualified'&&!lead.deal_id&&(lead.score??0)>=75)
      .sort((a,b)=>b.score!-a.score!).slice(0,3),
    followups:tasks.filter(task=>task.due<=date).slice(0,5),
  };
}
