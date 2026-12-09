set search_path=leadforge,public;

alter table workspaces add column stage_probabilities jsonb not null
  default '{"Qualified":0.3,"Proposal":0.55,"Negotiation":0.8}';
alter table deals add column probability_overridden boolean not null default false;
update deals set probability_overridden=true
where stage in ('Qualified','Proposal','Negotiation')
  and probability<>case stage when 'Qualified' then .3 when 'Proposal' then .55 else .8 end;

create index deal_history_snapshot on deal_history(workspace_id,deal_id,moved_on desc,moved_at desc,id desc);
create index deals_report_filter on deals(workspace_id,currency,created_on);
create index deals_forecast on deals(workspace_id,expected_close) where stage not in ('Won','Lost');
create index leads_report_cohort on leads(workspace_id,created_on,owner_id,source);
create index live_ai_jobs on jobs(workspace_id,updated_at) where state in ('queued','running');
create index jobs_actor_created on jobs(workspace_id,actor_id,created_at desc);

alter table workspaces add column ai_hourly_limit int not null default 500 check(ai_hourly_limit between 1 and 10000);
create table ai_requests (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  actor_id uuid references profiles(id),
  kind text not null check(kind in ('qualify','draft','reply_extract','assistant','embedding')),
  mode text not null check(mode in ('sample','live')),
  model text not null check(length(model)<=160),
  status text not null default 'started' check(status in ('started','complete','failed')),
  usage_source text not null check(usage_source in ('sample','actual','estimated','unavailable')),
  input_tokens int check(input_tokens>=0),
  output_tokens int check(output_tokens>=0),
  latency_ms int check(latency_ms>=0),
  estimated_cost_usd numeric(14,8) check(estimated_cost_usd>=0),
  reference_id uuid,
  created_at timestamptz not null default now(),
  primary key(workspace_id,id)
);
create index ai_request_window on ai_requests(workspace_id,created_at desc);
alter table ai_requests enable row level security;
create policy ai_request_read on ai_requests for select to authenticated using (is_staff(workspace_id) or actor_id=auth.uid() and member_role(workspace_id) is not null);
create policy ai_request_finish on ai_requests for update to authenticated using (actor_id=auth.uid() and member_role(workspace_id) is not null);
grant select on ai_requests to authenticated;
grant update(status,usage_source,input_tokens,output_tokens,latency_ms,estimated_cost_usd) on ai_requests to authenticated;

create function reserve_ai_request(w uuid, operation text, provider_mode text, model_name text, reference uuid)
returns uuid language plpgsql security definer set search_path=leadforge,pg_catalog as $$
declare allowance int; receipt uuid;
begin
  if current_setting('role',true)='authenticated' or auth.uid() is not null then
    if auth.uid() is null or member_role(w) is null then raise insufficient_privilege; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(w::text,71));
  select ai_hourly_limit into strict allowance from workspaces where id=w;
  if (select count(*) from ai_requests where workspace_id=w and created_at>now()-interval '1 hour')>=allowance then
    return null;
  end if;
  insert into ai_requests(workspace_id,actor_id,kind,mode,model,usage_source,reference_id)
    values(w,auth.uid(),operation,provider_mode,model_name,case when provider_mode='sample' then 'sample' else 'unavailable' end,reference)
    returning id into receipt;
  return receipt;
end $$;
revoke all on function reserve_ai_request(uuid,text,text,text,uuid) from public;
grant execute on function reserve_ai_request(uuid,text,text,text,uuid) to authenticated;
