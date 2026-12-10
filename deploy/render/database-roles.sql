-- Run through npm run demo:setup on the separate demo project.
do $$
begin
  if not exists (select from pg_roles where rolname = 'lf_demo_api') then
    create role lf_demo_api nologin noinherit;
  end if;
  if not exists (select from pg_roles where rolname = 'lf_demo_worker') then
    create role lf_demo_worker nologin noinherit;
  end if;
end $$;

-- Keep queued live and sample work separate across deployments sharing the same database.
grant execute on function leadforge.portfolio_worker_workspace(uuid) to lf_demo_worker;
do $$ declare item text; column_name text;
begin
  foreach item in array array['workspaces','jobs','outbox','documents','document_chunks','qualifications','draft_versions','ai_requests','ai_usage'] loop
    column_name=case when item='workspaces' then 'id' else 'workspace_id' end;
    execute format('drop policy if exists portfolio_worker_mode on leadforge.%I',item);
    execute format('create policy portfolio_worker_mode on leadforge.%I as restrictive to lf_demo_worker using (leadforge.portfolio_worker_workspace(%I)) with check (leadforge.portfolio_worker_workspace(%I))',
      item,column_name,column_name);
  end loop;
end $$;

grant authenticated to lf_demo_api;

grant usage on schema leadforge, extensions to lf_demo_worker;
grant select,delete on leadforge.document_chunks to lf_demo_worker;
grant delete on leadforge.documents to lf_demo_worker;
grant execute on function leadforge.reserve_ai_request(uuid,text,text,text,uuid) to lf_demo_worker;
grant select,update on leadforge.ai_requests to lf_demo_worker;
grant select on leadforge.workspaces, leadforge.memberships, leadforge.profiles,
  leadforge.leads, leadforge.contacts, leadforge.companies, leadforge.qualifications,
  leadforge.deals, leadforge.activities, leadforge.jobs, leadforge.outbox,
  leadforge.documents, leadforge.rules, leadforge.rule_versions, leadforge.rule_events,
  leadforge.rule_runs, leadforge.rule_action_runs, leadforge.tasks, leadforge.notifications,
  leadforge.approvals, leadforge.deliveries, leadforge.drafts, leadforge.draft_versions,
  leadforge.assistant_turns, leadforge.assistant_actions to lf_demo_worker;
grant update on leadforge.jobs, leadforge.outbox, leadforge.documents, leadforge.rule_events,
  leadforge.rule_runs, leadforge.rule_action_runs to lf_demo_worker;
-- The automation worker locks these source rows while checking current permissions and state.
grant update (id) on leadforge.leads, leadforge.deals, leadforge.contacts, leadforge.tasks, leadforge.rules to lf_demo_worker;
grant update (user_id) on leadforge.memberships to lf_demo_worker;
grant insert on leadforge.qualifications, leadforge.drafts, leadforge.draft_versions,
  leadforge.ai_usage, leadforge.audit, leadforge.document_chunks, leadforge.rule_events,
  leadforge.rule_runs, leadforge.rule_action_runs, leadforge.tasks, leadforge.notifications,
  leadforge.delivery_suppressions, leadforge.jobs, leadforge.outbox,
  leadforge.assistant_turns, leadforge.assistant_actions to lf_demo_worker;

-- Only the private worker role needs to poll across reviewer workspaces.
-- Table grants above still control which operations it can perform.
do $$ declare table_name text;
begin
  foreach table_name in array array['workspaces','memberships','profiles','leads','contacts','companies',
    'qualifications','deals','activities','jobs','outbox','documents','rules','rule_versions','rule_events',
    'rule_runs','rule_action_runs','tasks','notifications','drafts','draft_versions','ai_usage','audit','document_chunks',
    'assistant_turns','assistant_actions','approvals','deliveries','delivery_suppressions','ai_requests']
  loop
    execute format('drop policy if exists demo_worker on leadforge.%I', table_name);
    execute format('create policy demo_worker on leadforge.%I to lf_demo_worker using (true) with check (true)', table_name);
  end loop;
end $$;

revoke all on public.leadforge_migrations from public, authenticated;
do $$ begin
  if exists (select from pg_roles where rolname='anon') then
    revoke all on public.leadforge_migrations from anon;
  end if;
end $$;

-- The serverless consumer coordinates through PostgreSQL. The Docker worker keeps using BullMQ.
grant select,insert,update,delete on leadforge.worker_leases to lf_demo_worker;
drop policy if exists demo_worker_lease on leadforge.worker_leases;
create policy demo_worker_lease on leadforge.worker_leases to lf_demo_worker using (true) with check (true);

-- Portfolio Gemini shares limits across the private API and queue worker logins.
grant usage on schema leadforge to lf_demo_api;
grant execute on function leadforge.portfolio_ai_eligible(uuid) to lf_demo_api,lf_demo_worker;
grant select,insert,update,delete on leadforge.gemini_attempts,leadforge.gemini_circuits to lf_demo_api,lf_demo_worker;
do $$ declare role_name text; table_name text;
begin
  foreach role_name in array array['lf_demo_api','lf_demo_worker'] loop
    foreach table_name in array array['gemini_attempts','gemini_circuits'] loop
      execute format('drop policy if exists %I on leadforge.%I',role_name,table_name);
      execute format('create policy %I on leadforge.%I to %I using (true) with check (true)',role_name,table_name,role_name);
    end loop;
  end loop;
end $$;
