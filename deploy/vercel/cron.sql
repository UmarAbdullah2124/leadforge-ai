-- Hosted only. Run after the Vercel production hook and both Vault secrets exist.
begin;
create extension if not exists pg_cron;
create extension if not exists pg_net;

do $$ begin
  if not exists (select 1 from vault.decrypted_secrets where name='leadforge_queue_hook_url'
    and decrypted_secret ~ '^https://[A-Za-z0-9.-]+/api/work-tick$')
    or not exists (select 1 from vault.decrypted_secrets where name='leadforge_queue_hook_token'
    and decrypted_secret ~ '^[a-fA-F0-9]{64}$') then
    raise exception 'Set the production HTTPS hook URL and its 64-character secret in Supabase Vault first';
  end if;
end $$;

create or replace function leadforge.wake_pending_portfolio_work() returns bigint
language plpgsql security definer set search_path=pg_catalog,leadforge as $$
declare hook_url text; hook_token text;
begin
  if not exists (
    with active as (select id,demo_date,timezone from workspaces where deleting_at is null
      and (public_demo_expires_at is null or public_demo_expires_at>now()))
    select 1 from outbox o join jobs j on (j.workspace_id,j.id)=(o.workspace_id,o.job_id) join active w on w.id=j.workspace_id
      where (j.state='queued' or (j.state='running' and j.updated_at<=now()-interval '90 seconds')) and (j.retry_at is null or j.retry_at<=now())
    union all select 1 from documents d join active w on w.id=d.workspace_id
      where d.state in ('Queued','Deleting') or (d.state='Processing' and d.lease_until<=now()) or (d.state='Uploading' and d.upload_expires_at<=now())
    union all select 1 from rule_events e join active w on w.id=e.workspace_id where e.processed_at is null
    union all select 1 from rule_action_runs a join active w on w.id=a.workspace_id where a.state='Queued' and a.next_attempt_at<=now()
    union all select 1 from demo_visitors where (cleaned_at is null and cleanup_at<=now()) or (cleaned_at<now()-interval '1 hour' and created_at<now()-interval '1 hour')
    union all select 1 from tasks t join active w on w.id=t.workspace_id
      where t.completed_on is null and t.due<=coalesce(w.demo_date,(now() at time zone w.timezone)::date)
        and exists(select 1 from rules r join rule_versions v on (v.workspace_id,v.rule_id,v.version)=(r.workspace_id,r.id,r.current_version)
          where r.workspace_id=t.workspace_id and r.enabled and v.trigger='Task due')
        and not exists(select 1 from rule_events e where e.workspace_id=t.workspace_id and e.key='reminder:'||t.id||':'||t.due)
  ) then return null; end if;

  select decrypted_secret into hook_url from vault.decrypted_secrets where name='leadforge_queue_hook_url';
  select decrypted_secret into hook_token from vault.decrypted_secrets where name='leadforge_queue_hook_token';
  if hook_url is null or hook_token is null then raise exception 'LeadForge queue hook is unconfigured'; end if;
  return net.http_post(url=>hook_url,headers=>jsonb_build_object('Authorization','Bearer '||hook_token,'Content-Type','application/json'),
    body=>'{}'::jsonb,timeout_milliseconds=>10000);
end $$;
revoke all on function leadforge.wake_pending_portfolio_work() from public, anon, authenticated;
select cron.schedule('leadforge-portfolio-queue','* * * * *','select leadforge.wake_pending_portfolio_work()');
commit;
