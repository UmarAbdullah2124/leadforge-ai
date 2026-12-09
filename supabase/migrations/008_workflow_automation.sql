set search_path = leadforge, public;

alter table rules add column enabled_since timestamptz;
update rules set enabled_since=created_at where enabled;
alter table rules alter column enabled_since set default clock_timestamp();
alter table rule_versions
  drop constraint rule_versions_trigger_check,
  alter column threshold set default 75,
  alter column action drop not null,
  add column enabled boolean not null default true,
  add column conditions jsonb not null default '[]',
  add column actions jsonb not null default '[]',
  add column created_at timestamptz not null default clock_timestamp();
update rule_versions v set
  trigger=case v.trigger when 'Priority lead' then 'Lead qualification completed' when 'Negotiation entered' then 'Deal stage changed' else v.trigger end,
  conditions=case v.trigger when 'Priority lead' then jsonb_build_array(jsonb_build_object('field','score','op','gte','value',v.threshold))
    when 'Negotiation entered' then '[{"field":"stage","op":"eq","value":"Negotiation"}]'::jsonb else '[]'::jsonb end,
  actions=case v.action when 'Notify owner' then jsonb_build_array(jsonb_build_object('type','notify','title',v.name))
    else jsonb_build_array(jsonb_build_object('type','create_follow_up','title',v.name,'priority','Medium','dueDays',1)) end,
  enabled=case when v.version=r.current_version then r.enabled else true end, created_at=r.created_at
from rules r where (r.workspace_id,r.id)=(v.workspace_id,v.rule_id);
alter table rule_versions add constraint rule_versions_trigger_check check (trigger in (
  'Lead qualification completed','Lead priority changed','Deal stage changed','Task due','Conversation analysis completed','Outreach opt-out'));
alter table rule_versions add constraint rule_actions_length check (jsonb_array_length(actions) between 1 and 4);
alter table rule_events add column depth smallint not null default 0 check (depth between 0 and 1);
update rule_events set trigger='Lead qualification completed' where trigger='Priority lead';
update rule_events set trigger='Deal stage changed',payload=payload||'{"stage":"Negotiation"}'::jsonb where trigger='Negotiation entered';
alter table rule_runs drop constraint rule_runs_state_check,
  add constraint rule_runs_state_check check (state in ('Queued','Complete','Failed','Skipped'));
alter table tasks add column automation_depth smallint not null default 0 check (automation_depth between 0 and 1);

create table rule_action_runs (
  workspace_id uuid not null,
  id uuid not null default gen_random_uuid(),
  run_id uuid not null,
  action_index smallint not null check (action_index between 0 and 3),
  type text not null check (type in ('create_follow_up','notify','generate_draft','recommend_update','suppress_outreach')),
  state text not null default 'Queued' check (state in ('Queued','Complete','Failed','Skipped')),
  attempts integer not null default 0,
  cycle_attempts integer not null default 0 check (cycle_attempts between 0 and 3),
  next_attempt_at timestamptz not null default now(),
  finished_at timestamptz,
  error text,
  result jsonb,
  primary key (workspace_id,id),
  unique (workspace_id,run_id,action_index),
  foreign key (workspace_id,run_id) references rule_runs(workspace_id,id) on delete cascade
);
create index rule_action_due on rule_action_runs(next_attempt_at,run_id,action_index) where state='Queued';
insert into rule_action_runs(workspace_id,run_id,action_index,type,state,attempts,finished_at,error,result)
  select n.workspace_id,n.id,0,v.actions->0->>'type',n.state,n.attempts,
    case when n.state<>'Queued' then n.created_at end,n.error,
    case when n.effect_id is not null then jsonb_build_object('id',n.effect_id,'detail','Recorded by the prior workflow executor') end
  from rule_runs n join rule_versions v on (v.workspace_id,v.rule_id,v.version)=(n.workspace_id,n.rule_id,n.version);

create table delivery_suppressions (
  workspace_id uuid not null,
  version_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id,version_id),
  foreign key (workspace_id,version_id) references draft_versions(workspace_id,id) on delete cascade
);
alter table rule_action_runs enable row level security;
alter table delivery_suppressions enable row level security;
create policy action_history_staff on rule_action_runs for select to authenticated using (is_staff(workspace_id));
create policy action_retry_owner on rule_action_runs for update to authenticated using (member_role(workspace_id)='owner');
create policy suppression_read on delivery_suppressions for select to authenticated using (
  exists (select 1 from draft_versions v where (v.workspace_id,v.id)=(delivery_suppressions.workspace_id,delivery_suppressions.version_id))
);
create policy event_history_staff on rule_events for select to authenticated using (is_staff(workspace_id));
grant select on rule_action_runs,delivery_suppressions,rule_events to authenticated;
grant update (state,cycle_attempts,next_attempt_at,error,finished_at) on rule_action_runs to authenticated;

create function score_priority(score numeric) returns text language sql immutable
set search_path = pg_catalog as $$
  select case when score is null then 'Unscored' when round(score)>=75 then 'High' when round(score)>=50 then 'Medium' else 'Low' end
$$;

create or replace function publish_rule_event() returns trigger language plpgsql security definer
set search_path = leadforge, pg_catalog as $$
declare
  latest uuid;
  previous_score numeric;
  current_score numeric;
  snapshot jsonb;
begin
  if tg_table_name='qualifications' then
    current_score:=coalesce(new.override_score,new.total);
    snapshot:=jsonb_build_object('leadId',new.lead_id,'score',round(current_score),'priority',score_priority(current_score),
      'coverage',(select count(*) from jsonb_array_elements(coalesce(new.result->'evidence','[]')) item where item<>'null'::jsonb));
    if tg_op='INSERT' then
      insert into rule_events(workspace_id,key,trigger,payload)
        values(new.workspace_id,'qualification:'||new.id,'Lead qualification completed',snapshot) on conflict do nothing;
      select coalesce(q.override_score,q.total) into previous_score from qualifications q
        where q.workspace_id=new.workspace_id and q.lead_id=new.lead_id and q.id<>new.id
        order by q.created_at desc,q.id desc limit 1;
    else
      previous_score:=coalesce(old.override_score,old.total);
    end if;
    if score_priority(current_score)<>score_priority(previous_score) then
      select q.id into latest from qualifications q where q.workspace_id=new.workspace_id and q.lead_id=new.lead_id
        order by q.created_at desc,q.id desc limit 1;
      if latest=new.id then
        insert into rule_events(workspace_id,key,trigger,payload) values(new.workspace_id,
          'priority:'||new.id||':'||gen_random_uuid(),'Lead priority changed',
          snapshot||jsonb_build_object('previousPriority',score_priority(previous_score))) on conflict do nothing;
      end if;
    end if;
  elsif tg_table_name='deals' then
    if new.stage is distinct from old.stage then
      insert into rule_events(workspace_id,key,trigger,payload) values(new.workspace_id,'stage:'||new.id||':'||new.version,'Deal stage changed',
        jsonb_build_object('dealId',new.id,'leadId',new.lead_id,'stage',new.stage,'previousStage',old.stage)) on conflict do nothing;
    end if;
  elsif tg_table_name='contacts' then
    if new.permission='Opted out' and old.permission is distinct from new.permission then
      insert into rule_events(workspace_id,key,trigger,payload)
        values(new.workspace_id,'consent:'||new.id||':'||gen_random_uuid(),'Outreach opt-out',jsonb_build_object('contactId',new.id))
        on conflict do nothing;
    end if;
  elsif tg_table_name='jobs' then
    if new.kind='reply_extract' and new.state='complete' and old.state is distinct from new.state then
      insert into rule_events(workspace_id,key,trigger,payload)
        values(new.workspace_id,'conversation:'||new.id,'Conversation analysis completed',
          jsonb_build_object('leadId',new.lead_id,'activityId',new.activity_id,
            'proposalRequested',coalesce(new.result->'analysis'->'proposalRequested','false'::jsonb))) on conflict do nothing;
    end if;
  end if;
  return new;
end $$;
create trigger qualification_priority_rule after update of override_score on qualifications
  for each row execute function publish_rule_event();
create trigger conversation_rule after update of state on jobs for each row execute function publish_rule_event();
