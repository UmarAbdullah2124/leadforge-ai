set search_path = leadforge, public;

-- A queue wake-up can overlap a rollout. Route durable rows by the workspace's admission mode.
create function portfolio_worker_workspace(workspace uuid) returns boolean
language sql stable security definer set search_path = pg_catalog, leadforge as $$
  select coalesce(current_setting('leadforge.portfolio_gemini',true)='on',false)=exists(
    select 1 from leadforge.demo_visitors v where v.id=workspace and v.gemini_admitted_at is not null)
$$;
revoke all on function portfolio_worker_workspace(uuid) from public,anon,authenticated;

do $$ declare item text; column_name text;
begin
  if not exists(select 1 from pg_roles where rolname='lf_demo_worker') then return; end if;
  grant execute on function portfolio_worker_workspace(uuid) to lf_demo_worker;
  foreach item in array array['workspaces','jobs','outbox','documents','document_chunks','qualifications','draft_versions','ai_requests','ai_usage'] loop
    column_name=case when item='workspaces' then 'id' else 'workspace_id' end;
    execute format('create policy portfolio_worker_mode on leadforge.%I as restrictive to lf_demo_worker using (leadforge.portfolio_worker_workspace(%I)) with check (leadforge.portfolio_worker_workspace(%I))',
      item,column_name,column_name);
  end loop;
end $$;
