set search_path = leadforge, public;

alter table demo_visitors add column gemini_admitted_at timestamptz;

create function portfolio_ai_eligible(workspace uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, leadforge as $$
  select exists(select 1 from leadforge.demo_visitors v join leadforge.workspaces w on w.id=v.id
    where v.id=workspace and v.gemini_admitted_at is not null and v.cleaned_at is null
      and w.public_demo_expires_at>statement_timestamp())
$$;
revoke all on function portfolio_ai_eligible(uuid) from public, anon, authenticated;

create table gemini_attempts (
  id uuid primary key,
  workspace_id uuid not null,
  model text not null check (model in ('gemini-3.5-flash-lite','gemini-embedding-001')),
  reserved_at timestamptz not null,
  input_budget int not null check(input_budget>0),
  lease_until timestamptz
);
create index gemini_attempts_model_reserved on gemini_attempts (model,reserved_at desc);
create index gemini_attempts_reserved on gemini_attempts (reserved_at);
create table gemini_circuits (
  model text primary key check (model in ('gemini-3.5-flash-lite','gemini-embedding-001')),
  open_until timestamptz,
  pause_until timestamptz,
  first_failure_at timestamptz,
  failures int not null default 0
);
alter table gemini_attempts enable row level security;
alter table gemini_circuits enable row level security;
revoke all on gemini_attempts,gemini_circuits from public,anon,authenticated;
do $$
declare role_name text;
begin
  foreach role_name in array array['lf_demo_api','lf_demo_worker'] loop
    if exists(select 1 from pg_roles where rolname=role_name) then
      execute format('grant usage on schema leadforge to %I',role_name);
      execute format('grant execute on function leadforge.portfolio_ai_eligible(uuid) to %I',role_name);
      execute format('grant select,insert,update,delete on leadforge.gemini_attempts,leadforge.gemini_circuits to %I',role_name);
      execute format('create policy %I on leadforge.gemini_attempts to %I using (true) with check (true)',role_name,role_name);
      execute format('create policy %I on leadforge.gemini_circuits to %I using (true) with check (true)',role_name,role_name);
    end if;
  end loop;
end $$;
