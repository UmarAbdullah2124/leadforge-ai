set search_path=leadforge,public;

alter table workspaces add column public_demo_expires_at timestamptz;
alter table workspaces add constraint public_demo_ai_limit check (public_demo_expires_at is null or ai_hourly_limit<=40);

-- These dependent rows inherit workspace ownership from their parent records.
-- Follow that ownership chain when deleting a workspace with completed or queued work.
alter table outbox drop constraint outbox_workspace_id_job_id_fkey,
  add constraint outbox_workspace_id_job_id_fkey foreign key (workspace_id,job_id) references jobs(workspace_id,id) on delete cascade;
alter table ai_usage drop constraint ai_usage_workspace_id_job_id_fkey,
  add constraint ai_usage_workspace_id_job_id_fkey foreign key (workspace_id,job_id) references jobs(workspace_id,id) on delete cascade;
alter table reply_reviews drop constraint reply_reviews_workspace_id_job_id_fkey,
  add constraint reply_reviews_workspace_id_job_id_fkey foreign key (workspace_id,job_id) references jobs(workspace_id,id) on delete cascade;
alter table rule_versions drop constraint rule_versions_workspace_id_rule_id_fkey,
  add constraint rule_versions_workspace_id_rule_id_fkey foreign key (workspace_id,rule_id) references rules(workspace_id,id) on delete cascade;
alter table rule_runs drop constraint rule_runs_workspace_id_rule_id_version_fkey,
  add constraint rule_runs_workspace_id_rule_id_version_fkey foreign key (workspace_id,rule_id,version)
    references rule_versions(workspace_id,rule_id,version) on delete cascade,
  drop constraint rule_runs_workspace_id_event_key_fkey,
  add constraint rule_runs_workspace_id_event_key_fkey foreign key (workspace_id,event_key)
    references rule_events(workspace_id,key) on delete cascade;

-- This table never participates in the browser-facing data surface.
create table demo_visitors (
  id uuid primary key default gen_random_uuid(),
  client_key text not null check (client_key ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  cleanup_at timestamptz not null,
  cleaned_at timestamptz,
  attempts integer not null default 0
);
alter table demo_visitors enable row level security;
create index demo_visitors_rate on demo_visitors(client_key,created_at);
create index demo_visitors_cleanup on demo_visitors(cleanup_at) where cleaned_at is null;

create or replace function member_role(w uuid) returns text language sql stable security definer
set search_path=leadforge,pg_catalog as $$
  select m.role from memberships m join workspaces ws on ws.id=m.workspace_id
  where m.workspace_id=w and m.user_id=auth.uid() and ws.deleting_at is null
    and (ws.public_demo_expires_at is null or ws.public_demo_expires_at>statement_timestamp())
$$;
create or replace function owns_record(w uuid,owner uuid) returns boolean language sql stable security definer
set search_path=leadforge,pg_catalog as $$
  select coalesce((select m.role in ('owner','manager') or owner=auth.uid()
    from memberships m join workspaces ws on ws.id=m.workspace_id
    where m.workspace_id=w and m.user_id=auth.uid() and ws.deleting_at is null
      and (ws.public_demo_expires_at is null or ws.public_demo_expires_at>statement_timestamp())),false)
$$;
create or replace function visible_workspaces(staff_only boolean) returns setof uuid language sql stable security definer
set search_path=leadforge,pg_catalog as $$
  select m.workspace_id from memberships m join workspaces w on w.id=m.workspace_id
  where m.user_id=auth.uid() and w.deleting_at is null and (not staff_only or m.role in ('owner','manager'))
    and (w.public_demo_expires_at is null or w.public_demo_expires_at>statement_timestamp())
$$;

-- Visitors cannot move an expiry or turn an ordinary workspace into a trial.
revoke update on workspaces from authenticated;
grant update (name,timezone,stage_probabilities,ai_hourly_limit) on workspaces to authenticated;
