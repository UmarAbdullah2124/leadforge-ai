import type { Router } from 'express';
import { z } from 'zod';
import { amount,currency,day,email,id,line,longText,messageDirections,permissions,priorities,stageDefaults,statuses,type Deal,type Lead,type Member,type Task } from '@leadforge/shared';
import { first,rows } from '../db';
import { audit,conflict,createLead,dealQuery,importPreview,invalid,leadDetail,leadProjection,leadQuery,report,requestOnce,required,taskQuery } from '../domain';
import { owner,param,requestKey,staff,validOwner,type Scoped } from '../http';
import { createTask,leadPatch,moveDealStage,stageInput,taskInput,updateLead } from '../services/crm-actions';
import { analytics,lockStageConfig,reportCsv,reportFilters,stageConfig } from '../services/analytics';

const leadInput=z.object({name:line,company:line,email:email,brief:longText.optional(),title:line.optional(),source:line.optional(),permission:z.enum(permissions).optional(),owner:id.optional()});
const dealInput=z.object({title:line,amount,currency:currency.default('USD'),expectedClose:day.nullable().optional(),owner:id.optional()});

export function crmRoutes(router: Router,scope: Scoped) {
  router.get('/members',scope(({db,w})=>rows<Member>(db,`select p.id,p.name,p.email,m.role from memberships m join profiles p on p.id=m.user_id where m.workspace_id=$1 order by p.name`,[w])));
  router.get('/leads',scope(async ({db,w,req})=>{
    const filters=z.object({q:z.string().max(150).optional(),status:z.enum(statuses).optional(),owner:id.optional(),priority:z.enum(priorities).optional(),cursor:z.string().max(2048).optional(),limit:z.coerce.number().int().min(1).max(100).default(50),sort:z.enum(['newest','score','name']).default('newest')}).parse(req.query);
    const order=filters.sort==='score'?'coalesce(score,-1) desc,created_on desc,id'
      :filters.sort==='name'?'lower(company),id':'created_on desc,id';
    const cursorSchema=z.object({sort:z.enum(['newest','score','name']),id,created:day,name:z.string(),score:z.number()});
    let after:z.infer<typeof cursorSchema>|undefined;
    if(filters.cursor) {
      try {
        after=cursorSchema.parse(JSON.parse(Buffer.from(filters.cursor,'base64url').toString('utf8')));
        if(after.sort!==filters.sort) invalid('Choose the first page after changing the sort order.');
      } catch { invalid('This page cursor is invalid. Start on the first page.'); }
    }
    const newerDate='(created_on<cursor_date or (created_on=cursor_date and id>cursor_id))';
    const afterClause=filters.sort==='score'
      ?'coalesce(score,-1)<cursor_score or (coalesce(score,-1)=cursor_score and '+newerDate+')'
      :filters.sort==='name'
        ?'(lower(company),id)>(cursor_name,cursor_id)'
        :newerDate;
    const fastPage=filters.sort==='newest'&&!filters.q&&!filters.priority;
    const items=fastPage?await rows<Lead&{sort_name:string}>(db,`with lead_page as materialized (
      select * from leads where workspace_id=$1 and ($2::text is null and status<>'Archived' or status=$2)
        and ($3::uuid is null or owner_id=$3) and ($4::uuid is null or created_on<$5::date or (created_on=$5::date and id>$4))
      order by created_on desc,id limit $6
    ) select p.*,lower(company) sort_name from (${leadProjection('lead_page')}) p order by created_on desc,id`,
    [w,filters.status??null,filters.owner??null,after?.id??null,after?.created??null,filters.limit+1]):
    await rows<Lead&{sort_name:string}>(db,`with cursor_input as (select $7::uuid cursor_id,$8::text cursor_date,$9::text cursor_name,$10::float8 cursor_score)
      select leads.*, lower(company) sort_name from (${leadQuery}) leads cross join cursor_input where
      ($2::text is null or concat_ws(' ',name,company,email) ilike '%'||$2||'%')
      and ($3::text is null and status<>'Archived' or status=$3)
      and ($4::uuid is null or owner_id=$4)
      and ($5::text is null or case when score>=75 then 'High' when score>=50 then 'Medium' when score is not null then 'Low' end=$5)
      and (cursor_id is null or ${afterClause})
      order by ${order} limit $6`,[w,filters.q||null,filters.status||null,filters.owner||null,filters.priority||null,filters.limit+1,
        after?.id||null,after?.created||null,after?.name||null,after?.score??null]);
    const page=items.slice(0,filters.limit);
    const last=page.at(-1);
    const nextCursor=last&&items.length>filters.limit?Buffer.from(JSON.stringify({sort:filters.sort,id:last.id,created:last.created_on,
      name:last.sort_name,score:last.score??-1})).toString('base64url'):null;
    return {items:page.map(({sort_name:_sortName,...lead})=>lead),nextCursor};
  }));
  router.post('/leads',scope(async c=>{
    const input=leadInput.parse(c.req.body);
    const owner=await validOwner(c,input.owner);
    await c.db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[c.w]);
    return createLead(c.db,c.w,c.actor,c.date,{...input,owner});
  },201));
  router.post('/leads/import',scope(async ({db,w,actor,date,req})=>{
    const input=z.object({mode:z.enum(['preview','commit']),csv:z.string().min(1).max(500000)}).parse(req.body);
    if(input.mode==='preview') return importPreview(db,w,input.csv);
    return requestOnce(db,w,actor,'import',requestKey(req),input.csv,async ()=>{
      await db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[w]);
      const preview=await importPreview(db,w,input.csv);
      const created:string[]=[];
      for(const row of preview.rows.filter(row=>row.status==='Ready')) {
        const lead=await createLead(db,w,actor,date,{...row,source:'CSV import'});
        created.push(lead.id);
      }
      return {created,imported:created.length,preview};
    });
  }));
  router.get('/leads/:id',scope(({db,w,req})=>leadDetail(db,w,param(req))));
  router.patch('/leads/:id',scope(c=>updateLead(c,param(c.req),leadPatch.parse(c.req.body))));
  router.delete('/leads/:id',scope(async ({db,w,actor,req})=>{
    const lead=required(await first(db,"update leads set status='Archived' where workspace_id=$1 and id=$2 returning id",[w,param(req)]));
    await audit(db,w,actor,'Lead archived',lead.id);
    return lead;
  }));
  const convert: Scoped=scope;
  const convertRoute=convert(async c=>{
    const input=dealInput.extend({leadId:id.optional()}).parse(c.req.body);
    const leadId=input.leadId??param(c.req);
    const {db,w,actor,date,req}=c;
    return requestOnce(db,w,actor,'convert',requestKey(req),{...input,leadId},async()=>{
      await lockStageConfig(db,w);
      const lead=required(await first<{id:string;status:string;owner_id:string}>(db,'select id,status,owner_id from leads where workspace_id=$1 and id=$2 for update',[w,leadId]));
      const current=await first<{id:string}>(db,'select id from deals where workspace_id=$1 and lead_id=$2',[w,leadId]);
      if (current) return current;
      if (lead.status!=='Qualified') invalid('Review qualification before converting this lead.');
      if(input.owner && input.owner!==lead.owner_id) invalid('Assign the lead before changing its linked deal owner.');
      const base=required(await stageConfig(db,w)).stage_probabilities.Qualified;
      const deal=required(await first<{id:string}>(db,`insert into deals(workspace_id,lead_id,owner_id,title,amount,currency,created_on,stage_entered,expected_close,probability)
        values($1,$2,$3,$4,$5,$6,$7,$7,$8,$9) returning id`,[w,leadId,lead.owner_id,input.title,input.amount,input.currency,date,input.expectedClose||null,base]));
      await db.query("insert into deal_history(workspace_id,deal_id,stage,actor_id,moved_on) values($1,$2,'Qualified',$3,$4)",[w,deal.id,actor,date]);
      await audit(db,w,actor,'Lead converted',deal.id,{leadId});
      return deal;
    });
  },201);
  router.post('/leads/:id/convert',convertRoute);
  router.post('/deals',convertRoute);
  router.get('/deals',scope(({db,w})=>rows<Deal>(db,dealQuery+' order by d.stage_entered,d.created_on,d.id',[w])));
  router.get('/deals/:id',scope(async({db,w,req,role})=>{
    const deal=required(await first<Deal>(db,dealQuery+' and d.id=$2',[w,param(req)]));
    const history=await rows(db,`select h.id,h.from_stage,h.stage,h.moved_on::text,h.moved_at,h.reason,coalesce(p.name,'Former member') actor from deal_history h
      left join memberships m on (m.workspace_id,m.user_id)=(h.workspace_id,h.actor_id)
      left join profiles p on p.id=m.user_id where h.workspace_id=$1 and h.deal_id=$2 order by h.moved_on desc,h.moved_at desc`,[w,deal.id]);
    const probabilityHistory=role==='representative'?[]:await rows(db,`select a.id,a.created_at,
      coalesce(p.name,'Former member') actor,(a.details->>'previous')::float8 previous,
      (a.details->>'probability')::float8 probability,a.details->>'reason' reason
      from audit a left join memberships m on (m.workspace_id,m.user_id)=(a.workspace_id,a.actor_id)
      left join profiles p on p.id=m.user_id where a.workspace_id=$1 and a.entity_id=$2 and a.action='Deal probability changed'
      order by a.created_at desc,a.id desc limit 25`,[w,deal.id]);
    return {...deal,history,probabilityHistory};
  }));
  router.patch('/deals/:id',scope(async({db,w,actor,role,req})=>{
    const input=dealInput.omit({owner:true}).partial().extend({probability:z.number().min(0).max(1).multipleOf(.0001).nullable().optional(),
      probabilityReason:line.optional(),version:z.number().int().positive()}).parse(req.body);
    if(input.probability!==undefined) await lockStageConfig(db,w);
    const deal=required(await first<Deal>(db,dealQuery+' and d.id=$2 for update of d',[w,param(req)]));
    if(input.version!==deal.version) conflict('This deal changed. Reopen it to review the current version.');
    const change=input.probability!==undefined&&input.probability!==deal.probability&&!(input.probability===null&&!deal.probability_overridden);
    let probability=deal.probability,overridden=!!deal.probability_overridden;
    if(change) {
      staff(role);
      if(deal.stage==='Won'||deal.stage==='Lost') invalid('Reopen this deal before changing its probability.');
      if(!input.probabilityReason) invalid('Add a reason for changing the closing probability.');
      probability=input.probability??required(await stageConfig(db,w)).stage_probabilities[deal.stage];
      overridden=input.probability!==null;
      await audit(db,w,actor,'Deal probability changed',deal.id,{previous:deal.probability,probability,overridden,reason:input.probabilityReason});
    }
    await db.query('update deals set title=$3,amount=$4,currency=$5,expected_close=$6,probability=$7,probability_overridden=$8,version=version+1 where workspace_id=$1 and id=$2',
      [w,deal.id,input.title??deal.title,input.amount??deal.amount,input.currency??deal.currency,input.expectedClose===undefined?deal.expected_close:input.expectedClose,probability,overridden]);
    await audit(db,w,actor,'Deal edited',deal.id);
    return {id:deal.id};
  }));
  router.patch('/deals/:id/stage',scope(c=>moveDealStage(c,param(c.req),stageInput.parse(c.req.body))));
  router.get('/tasks',scope(({db,w})=>rows<Task>(db,taskQuery+' order by t.due,t.created_on,t.id',[w])));
  router.post('/tasks',scope(c=>createTask(c,taskInput.parse(c.req.body)),201));
  router.patch('/tasks/:id',scope(async c=>{
    const {db,w,req,actor,date}=c;
    const input=z.object({completed:z.boolean().optional(),owner:id.optional(),title:line.optional(),due:day.optional(),priority:z.enum(priorities).optional()}).parse(req.body);
    const task=required(await first<Task>(db,`select id,owner_id,title,priority,due::text,completed_on::text from tasks where workspace_id=$1 and id=$2 for update`,[w,param(req)]));
    const ownerId=input.owner?await validOwner(c,input.owner):task.owner_id;
    await db.query(`update tasks set completed_on=case when $3 then coalesce(completed_on,$4::date) when $3=false then null else completed_on end,
      completed_at=case when $3 then coalesce(completed_at,now()) when $3=false then null else completed_at end,
      owner_id=$5,title=$6,due=$7,priority=$8 where workspace_id=$1 and id=$2`,
      [w,task.id,input.completed??null,date,ownerId,input.title??task.title,input.due??task.due,input.priority??task.priority]);
    const changed=input.completed!==undefined&&input.completed!==!!task.completed_on;
    if(changed||input.owner||input.title||input.due||input.priority) await audit(db,w,actor,changed?(input.completed?'Task completed':'Task reopened'):'Task edited',task.id);
    return {id:task.id};
  }));
  router.get('/reports/summary',scope(({db,w,date,req})=>{
    const filters=z.object({from:day.default(date.slice(0,7)+'-01'),to:day.default(date),currency:currency.default('USD')}).parse(req.query);
    if(filters.from>filters.to||filters.to>date) invalid('Select a date range ending on or before the workspace date.');
    return report(db,w,date,filters.from,filters.to,filters.currency);
  }));
  router.get('/reports/analytics',scope(c=>analytics(c,reportFilters(c.date,c.req.query))));
  router.get('/reports/export',scope(async c=>{
    staff(c.role);
    const filters=reportFilters(c.date,c.req.query);
    const result=await analytics(c,filters);
    await audit(c.db,c.w,c.actor,'Analytics CSV exported',null,filters);
    return reportCsv(result,filters);
  },200,'csv'));
  router.get('/forecast/defaults',scope(async({db,w})=>required(await stageConfig(db,w)).stage_probabilities));
  router.patch('/forecast/defaults',scope(async({db,w,role,actor,req})=>{
    owner(role);
    const defaults=stageDefaults.parse(req.body);
    await lockStageConfig(db,w);
    const previous=required(await stageConfig(db,w)).stage_probabilities;
    await db.query('update workspaces set stage_probabilities=$2 where id=$1',[w,defaults]);
    await db.query(`update deals set probability=($2::jsonb->>stage)::numeric,version=version+1 where workspace_id=$1
      and not probability_overridden and stage not in ('Won','Lost') and probability<>($2::jsonb->>stage)::numeric`,[w,defaults]);
    await audit(db,w,actor,'Forecast defaults updated',null,{previous,defaults});
    return defaults;
  }));
  router.get('/directory',scope(async ({db,w})=>({
    contacts:await rows(db,`select c.id,c.company_id,c.name,c.email,c.title,c.phone,c.notes,c.permission,co.name company,l.id lead_id from contacts c
      join companies co on (co.workspace_id,co.id)=(c.workspace_id,c.company_id)
      left join leads l on (l.workspace_id,l.contact_id)=(c.workspace_id,c.id) where c.workspace_id=$1 order by c.name`,[w]),
    companies:await rows(db,'select id,name,website,notes from companies where workspace_id=$1 order by name',[w]),
  })));
  router.post('/companies',scope(async({db,w,actor,req,role})=>{
    staff(role);
    const input=z.object({name:line,website:z.url({protocol:/^https?$/}).nullable().optional(),notes:longText.optional()}).parse(req.body);
    const item=required(await first(db,'insert into companies(workspace_id,name,website,notes) values($1,$2,$3,$4) returning id',[w,input.name,input.website??null,input.notes??'']));
    await audit(db,w,actor,'Company added',item.id);
    return item;
  },201));
  router.patch('/companies/:id',scope(async({db,w,actor,req})=>{
    const input=z.object({name:line,website:z.url({protocol:/^https?$/}).nullable(),notes:longText}).parse(req.body);
    const item=required(await first(db,'update companies set name=$3,website=$4,notes=$5 where workspace_id=$1 and id=$2 returning id',[w,param(req),input.name,input.website,input.notes]));
    await audit(db,w,actor,'Company edited',item.id);
    return item;
  }));
  router.post('/contacts',scope(async({db,w,actor,req,role})=>{
    staff(role);
    const input=z.object({name:line,email,companyId:id,title:line.nullable(),phone:line.nullable(),notes:longText,permission:z.enum(permissions)}).parse(req.body);
    required(await first(db,'select id from companies where workspace_id=$1 and id=$2',[w,input.companyId]));
    await db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[w]);
    const item=required(await first(db,'insert into contacts(workspace_id,name,email,company_id,title,phone,notes,permission) values($1,$2,$3,$4,$5,$6,$7,$8) returning id',[w,input.name,input.email,input.companyId,input.title,input.phone,input.notes,input.permission]));
    await audit(db,w,actor,'Contact added',item.id);
    return item;
  },201));
  router.patch('/contacts/:id',scope(async({db,w,actor,req})=>{
    const input=z.object({name:line,email,title:line.nullable(),phone:line.nullable(),notes:longText,permission:z.enum(permissions)}).parse(req.body);
    await db.query('select pg_advisory_xact_lock(hashtextextended($1,0))',[w]);
    const item=required(await first(db,'update contacts set name=$3,email=$4,title=$5,phone=$6,notes=$7,permission=$8 where workspace_id=$1 and id=$2 returning id',[w,param(req),input.name,input.email,input.title,input.phone,input.notes,input.permission]));
    await audit(db,w,actor,'Contact edited',item.id);
    return item;
  }));
  router.get('/activities',scope(({db,w})=>rows(db,`select a.id,a.lead_id,a.title,a.body,a.source,a.source_ref,a.date::text,a.direction,a.occurred_at,co.name company from activities a
    join leads l on (l.workspace_id,l.id)=(a.workspace_id,a.lead_id)
    join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id)
    join companies co on (co.workspace_id,co.id)=(c.workspace_id,c.company_id)
    where a.workspace_id=$1 and a.source in ('Incoming email','Discovery call','Manual conversation','Simulated delivery','Gmail','Gmail delivery')
    order by a.date desc,a.occurred_at desc limit 100`,[w])));
  router.post('/activities',scope(async({db,w,actor,date,req})=>{
    const input=z.object({leadId:id,title:line,
      body:z.string().max(30_000).refine(text=>text.trim()&&!text.includes('\0'),'Enter readable conversation text.'),
      direction:z.enum(messageDirections).optional(),occurredAt:z.iso.datetime({offset:true}).optional(),
    }).refine(value=>!!value.direction===!!value.occurredAt,'Supply both a message direction and a date and time.').parse(req.body);
    const lead=required(await first<{company:string}>(db,`select co.name company from leads l
      join contacts c on (c.workspace_id,c.id)=(l.workspace_id,l.contact_id)
      join companies co on (co.workspace_id,co.id)=(c.workspace_id,c.company_id)
      where l.workspace_id=$1 and l.id=$2`,[w,input.leadId]));
    const item=required(await first(db,`insert into activities(workspace_id,lead_id,title,body,source,date,actor_id,direction,occurred_at)
      select id,$2,$3,$4,'Manual conversation',coalesce(($8::timestamptz at time zone timezone)::date,$5::date),$6,$7,
        coalesce($8::timestamptz,now()) from workspaces where id=$1 returning id,lead_id,title,body,source,source_ref,date::text,direction,occurred_at`,
      [w,input.leadId,input.title,input.body,date,actor,input.direction??null,input.occurredAt??null]));
    await audit(db,w,actor,'Conversation recorded',item.id,{direction:input.direction});
    return {...item,company:lead.company};
  },201));
}
