set search_path = leadforge, public;

create table documents (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  uploader_id uuid not null references profiles(id),
  name text not null,
  body text not null,
  state text not null default 'Queued' check (state in ('Queued','Indexed','Failed')),
  error text,
  created_at timestamptz not null default now(),
  primary key (workspace_id,id)
);
create table document_chunks (
  workspace_id uuid not null,
  document_id uuid not null,
  part integer not null,
  text text not null,
  terms tsvector generated always as (to_tsvector('english',text)) stored,
  primary key (workspace_id,document_id,part),
  foreign key (workspace_id,document_id) references documents(workspace_id,id) on delete cascade
);
create index document_search on document_chunks using gin(terms);
create index document_pending on documents(created_at) where state='Queued';

create table rules (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  current_version integer not null default 1,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  primary key(workspace_id,id)
);
create table rule_versions (
  workspace_id uuid not null,
  rule_id uuid not null,
  version integer not null,
  name text not null,
  trigger text not null check(trigger in ('Priority lead','Task due','Negotiation entered','Outreach opt-out')),
  threshold integer not null check(threshold between 75 and 100),
  action text not null check(action in ('Notify owner','Create follow-up')),
  actor_id uuid not null references profiles(id),
  primary key(workspace_id,rule_id,version),
  foreign key (workspace_id,rule_id) references rules(workspace_id,id)
);
create table rule_events (
  workspace_id uuid not null references workspaces(id),
  key text not null,
  trigger text not null,
  payload jsonb not null,
  created_at timestamptz not null default now(),
  processed_at timestamptz,
  primary key(workspace_id,key)
);
create index rule_pending on rule_events(created_at) where processed_at is null;
create table rule_runs (
  workspace_id uuid not null,
  id uuid not null default gen_random_uuid(),
  rule_id uuid not null,
  version integer not null,
  event_key text not null,
  state text not null default 'Queued' check(state in ('Queued','Complete','Failed')),
  attempts integer not null default 0,
  error text,
  effect_id uuid,
  created_at timestamptz not null default now(),
  primary key(workspace_id,id),
  unique(workspace_id,rule_id,event_key),
  foreign key(workspace_id,rule_id,version) references rule_versions(workspace_id,rule_id,version),
  foreign key(workspace_id,event_key) references rule_events(workspace_id,key)
);
create index run_pending on rule_runs(created_at) where state='Queued';
create table notifications (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  user_id uuid not null references profiles(id),
  title text not null,
  href text not null,
  created_at timestamptz not null default now(),
  primary key(workspace_id,id)
);

create function publish_rule_event() returns trigger language plpgsql security definer
set search_path = leadforge, pg_catalog as $$
begin
  if tg_table_name='qualifications' then
    insert into rule_events(workspace_id,key,trigger,payload)
      values(new.workspace_id,'qualification:'||new.id,'Priority lead',jsonb_build_object('leadId',new.lead_id,'score',round(new.total)))
      on conflict do nothing;
  elsif tg_table_name='deals' then
    if new.stage='Negotiation' and old.stage is distinct from new.stage then
    insert into rule_events(workspace_id,key,trigger,payload)
      values(new.workspace_id,'negotiation:'||new.id||':'||new.version,'Negotiation entered',jsonb_build_object('dealId',new.id,'leadId',new.lead_id))
      on conflict do nothing;
    end if;
  elsif tg_table_name='contacts' then
    if new.permission='Opted out' and old.permission is distinct from new.permission then
    insert into rule_events(workspace_id,key,trigger,payload)
      values(new.workspace_id,'consent:'||new.id||':'||gen_random_uuid(),'Outreach opt-out',jsonb_build_object('contactId',new.id))
      on conflict do nothing;
    end if;
  end if;
  return new;
end $$;
revoke all on function publish_rule_event() from public;
create trigger qualification_rule after insert on qualifications for each row execute function publish_rule_event();
create trigger deal_rule after update of stage on deals for each row execute function publish_rule_event();
create trigger contact_rule after update of permission on contacts for each row execute function publish_rule_event();

do $$ declare t text; begin
  foreach t in array array['documents','document_chunks','rules','rule_versions','rule_events','rule_runs','notifications'] loop
    execute format('alter table %I enable row level security',t);
  end loop;
end $$;
create policy documents_read on documents for select to authenticated using (member_role(workspace_id) is not null);
create policy documents_add on documents for insert to authenticated with check (is_staff(workspace_id) and uploader_id=auth.uid());
create policy documents_delete on documents for delete to authenticated using (is_staff(workspace_id));
create policy documents_retry on documents for update to authenticated using (is_staff(workspace_id)) with check (is_staff(workspace_id));
create policy chunks_read on document_chunks for select to authenticated using (member_role(workspace_id) is not null);
create policy rules_read on rules for select to authenticated using (is_staff(workspace_id));
create policy rules_owner on rules for all to authenticated using (member_role(workspace_id)='owner');
create policy rule_versions_read on rule_versions for select to authenticated using (is_staff(workspace_id));
create policy rule_versions_add on rule_versions for insert to authenticated with check (member_role(workspace_id)='owner' and actor_id=auth.uid());
create policy runs_read on rule_runs for select to authenticated using (is_staff(workspace_id));
create policy runs_retry on rule_runs for update to authenticated using (member_role(workspace_id)='owner');
create policy notifications_read on notifications for select to authenticated using (member_role(workspace_id) is not null and user_id=auth.uid());
grant select on documents,document_chunks,rules,rule_versions,rule_runs,notifications to authenticated;
grant insert,update,delete on documents to authenticated;
grant insert,update on rules to authenticated;
grant insert on rule_versions to authenticated;
grant update on rule_runs to authenticated;
