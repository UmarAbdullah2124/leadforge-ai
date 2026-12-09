import type { PoolClient } from 'pg';
import { currency,day,id,line,stages } from '@leadforge/shared';
import { z } from 'zod';
import { first } from '../db';
import { invalid,required } from '../domain';
import type { WorkspaceActor } from '../http';

export function reportFilters(date:string,query:unknown) {
  const filters=z.strictObject({from:day.default(date.slice(0,7)+'-01'),to:day.default(date),
    owner:id.optional(),stage:z.enum(stages).optional(),source:line.optional(),currency:currency.optional()}).parse(query);
  if(filters.from>filters.to||filters.to>date||Date.parse(filters.to)-Date.parse(filters.from)>731*86400000) {
    invalid('Choose up to two years ending on or before the workspace date.');
  }
  return filters;
}
type Filters=ReturnType<typeof reportFilters>;
export async function analytics(c:WorkspaceActor,filters:Filters) {
  const {db,w,date,role,actor}=c;
  if(role==='representative'&&filters.owner&&filters.owner!==actor) invalid('Choose your own records for owner filtering.');
  return required(await first<Analytics>(db,analyticsSql,[w,filters.from,filters.to,date,filters.owner??null,
    filters.stage??null,filters.source??null,filters.currency??null,role!=='representative']));
}

export const analyticsSql=`
with workspace_leads as materialized (
  select id,owner_id,source,created_on from leads where workspace_id=$1
), cohort as materialized (
  select l.id,l.owner_id,l.source from workspace_leads l where l.created_on between $2 and $3
    and ($5::uuid is null or l.owner_id=$5) and ($7::text is null or l.source=$7)
), deal_base as materialized (
  select d.* from deals d join workspace_leads l on l.id=d.lead_id
  where d.workspace_id=$1 and ($5::uuid is null or d.owner_id=$5)
    and ($7::text is null or l.source=$7) and ($8::text is null or d.currency=$8)
), history as materialized (
  select d.*,coalesce(h.stage,case when d.stage_entered<=$3 then d.stage else 'Qualified' end) report_stage,
    coalesce(h.moved_on,case when d.stage_entered<=$3 then d.stage_entered else d.created_on end) entered
  from deal_base d left join lateral (
    select stage,moved_on from deal_history where workspace_id=$1 and deal_id=d.id and moved_on<=$3
    order by moved_on desc,moved_at desc,id desc limit 1
  ) h on true where d.created_on<=$3
), selected as materialized (
  select * from history where $6::text is null or report_stage=$6
), lead_counts as materialized (
  select c.*,exists(select 1 from selected where lead_id=c.id) converted from cohort c
), task_base as materialized (
  select t.*,coalesce(t.lead_id,d.lead_id) related_lead
  from tasks t left join deals d on (d.workspace_id,d.id)=(t.workspace_id,t.deal_id)
  left join workspace_leads l on l.id=coalesce(t.lead_id,d.lead_id)
  where t.workspace_id=$1 and ($5::uuid is null or t.owner_id=$5) and ($7::text is null or l.source=$7)
), due_tasks as materialized (
  select * from task_base where due between $2 and $3 and created_on<=$3
    and (($6::text is null and $8::text is null) or exists(select 1 from selected s where s.lead_id=task_base.related_lead))
), open_now as materialized (
  select d.*,greatest(0,$4::date-d.stage_entered) age,
    exists(select 1 from task_base t where t.related_lead=d.lead_id and t.due<$4 and t.completed_on is null) overdue
  from deal_base d where d.stage not in ('Won','Lost') and d.created_on<=$4 and ($6::text is null or d.stage=$6)
), totals as (
  select currency,count(*)::int deals,
    count(*) filter (where report_stage not in ('Won','Lost'))::int open,
    coalesce(sum(amount) filter (where report_stage not in ('Won','Lost')),0)::float8 "openValue",
    count(*) filter (where report_stage='Won' and entered between $2 and $3)::int won,
    count(*) filter (where report_stage='Lost' and entered between $2 and $3)::int lost,
    coalesce(sum(amount) filter (where report_stage='Won' and entered between $2 and $3),0)::float8 "wonValue",
    coalesce(sum(amount) filter (where report_stage='Lost' and entered between $2 and $3),0)::float8 "lostValue",
    round(avg(amount),2)::float8 "averageValue"
  from selected group by currency
), distribution as (
  select currency,report_stage stage,count(*)::int count,sum(amount)::float8 value,
    round(avg(greatest(0,$3::date-entered)),1)::float8 "averageDays"
  from selected group by currency,report_stage
), forecast as (
  select currency,to_char(expected_close,'YYYY-MM') as "month",count(*)::int count,
    sum(amount)::float8 amount,round(sum(amount*probability),2)::float8 weighted
  from open_now where expected_close>=$4 and expected_close<date_trunc('month',$4::date::timestamp)+interval '6 months'
  group by currency,"month"
), risk as (
  select id,title,currency,amount::float8,stage,age,overdue,expected_close::text "expectedClose",
    coalesce(expected_close<$4,false) past_due from open_now
  where age>=30 or overdue or expected_close<$4 order by overdue desc,age desc,id limit 25
), sources as (
  select source,count(*)::int leads,count(*) filter(where converted)::int converted
  from lead_counts group by source order by leads desc,source limit 100
), people as (
  select m.user_id id,p.name,(select count(*)::int from lead_counts where owner_id=m.user_id) leads,
    (select count(*)::int from lead_counts where owner_id=m.user_id and converted) converted,
    (select count(*)::int from due_tasks where owner_id=m.user_id) due,
    (select count(*)::int from due_tasks where owner_id=m.user_id and completed_on<=$3) completed,
    coalesce((select jsonb_agg(r order by currency) from (
      select currency,count(*) filter (where report_stage='Won')::int won,
        coalesce(sum(amount) filter(where report_stage='Won'),0)::float8 "wonValue",
        count(*) filter (where report_stage='Lost')::int lost
      from selected where owner_id=m.user_id and report_stage in ('Won','Lost') and entered between $2 and $3 group by currency
    ) r),'[]') results
  from memberships m join profiles p on p.id=m.user_id where $9::boolean and m.workspace_id=$1 and ($5::uuid is null or m.user_id=$5)
  order by lower(p.name),m.user_id limit 200
)
select (select count(*)::int from lead_counts) leads,(select count(*)::int from lead_counts where converted) converted,
  (select count(*)::int from due_tasks) due,(select count(*)::int from due_tasks where completed_on<=$3) completed,
  (select count(*)::int from open_now where expected_close is null) unscheduled,
  (select count(*)::int from open_now where age>=30 or overdue or expected_close<$4) "riskCount",
  coalesce((select jsonb_agg(t order by currency) from totals t),'[]') totals,
  coalesce((select jsonb_agg(s order by currency,stage) from distribution s),'[]') stages,
  coalesce((select jsonb_agg(f order by f."month",currency) from forecast f),'[]') forecast,
  coalesce((select jsonb_agg(r order by overdue desc,age desc,id) from risk r),'[]') risks,
  coalesce((select jsonb_agg(s order by leads desc,source) from sources s),'[]') sources,
  coalesce((select jsonb_agg(p order by lower(name),id) from people p),'[]') people,
  coalesce((select jsonb_agg(source order by source) from (select distinct source from workspace_leads order by source limit 200) s),'[]') "sourceOptions",
  coalesce((select jsonb_agg(currency order by currency) from (select distinct currency from deals where workspace_id=$1) d),'[]') "currencyOptions"
`;

interface Counts {leads:number;converted:number;due:number;completed:number}
interface Results {currency:string;won:number;lost:number;wonValue:number}
export interface Analytics extends Counts {
  unscheduled:number;riskCount:number;sourceOptions:string[];currencyOptions:string[];
  totals:(Results&{deals:number;open:number;openValue:number;lostValue:number;averageValue:number})[];
  stages:{currency:string;stage:typeof stages[number];count:number;value:number;averageDays:number}[];
  forecast:{currency:string;month:string;count:number;amount:number;weighted:number}[];
  risks:{id:string;title:string;currency:string;amount:number;stage:string;age:number;overdue:boolean;past_due:boolean;expectedClose:string|null}[];
  sources:{source:string;leads:number;converted:number}[];
  people:(Counts&{id:string;name:string;results:Results[]})[];
}

export function reportCsv(data:Analytics,filters:Filters) {
  const rate=(n:number,d:number)=>d?Math.round(n/d*1000)/10:null;
  const rows:(string|number|null)[][]=[
    ['section','group','currency','metric','value'],
    ...Object.entries(filters).map(([metric,value])=>['filters','',null,metric,value??null]),
    ...Object.entries({leads:data.leads,converted:data.converted,due:data.due,completed:data.completed}).map(([metric,value])=>['cohort','',null,metric,value]),
    ['cohort','',null,'conversion_percent',rate(data.converted,data.leads)],
    ['cohort','',null,'follow_up_completion_percent',rate(data.completed,data.due)],
  ];
  for(const {currency,...totals} of data.totals) Object.entries(totals).forEach(([metric,value])=>rows.push(['sales','',currency,metric,value]));
  for(const {currency,won,lost} of data.totals) rows.push(['sales','',currency,'win_rate_percent',rate(won,won+lost)]);
  for(const {currency,stage,...totals} of data.stages) Object.entries(totals).forEach(([metric,value])=>rows.push(['stage',stage,currency,metric,value]));
  for(const {currency,month,...totals} of data.forecast) Object.entries(totals).forEach(([metric,value])=>rows.push(['forecast_estimate',month,currency,metric,value]));
  for(const {source,leads,converted} of data.sources) rows.push(['source',source,null,'leads',leads],['source',source,null,'converted',converted]);
  for(const {id,name,results,...totals} of data.people) {
    Object.entries(totals).forEach(([metric,value])=>rows.push(['representative',name+' ('+id+')',null,metric,value]));
    for(const {currency,...values} of results) Object.entries(values).forEach(([metric,value])=>rows.push(['representative',name+' ('+id+')',currency,metric,value]));
  }
  const escape=(value:string|number|null)=>{
    if(value===null) return '';
    if(typeof value==='number') return String(value);
    const safe=/^[\p{White_Space}\p{Cf}]*[=+@-]|^[\t\r\n]/u.test(value)?"'"+value:value;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  return rows.map(row=>row.map(escape).join(',')).join('\r\n')+'\r\n';
}

export function stageConfig(db:PoolClient,w:string) {
  return first<{stage_probabilities:import('@leadforge/shared').StageDefaults}>(db,'select stage_probabilities from workspaces where id=$1',[w]);
}
export function lockStageConfig(db:PoolClient,w:string) {
  return db.query('select pg_advisory_xact_lock(hashtextextended($1,72))',[w]);
}
