set search_path = leadforge, public;

create table google_connections (
  workspace_id uuid primary key references workspaces(id),
  actor_id uuid not null references profiles(id),
  subject text not null,
  email text not null,
  capabilities text[] not null check (capabilities <@ array['gmail_read','gmail_send','calendar']),
  generation integer not null default 1,
  state text not null check (state in ('Connected','Reconnect required','Disconnecting','Disconnected')),
  history_id text,
  last_sync_at timestamptz,
  next_sync_at timestamptz not null default now(),
  analyze_incoming boolean not null default false,
  error text
);
create unique index google_active_account on google_connections(subject) where state<>'Disconnected';
create table google_tokens (
  workspace_id uuid primary key references google_connections(workspace_id) on delete cascade,
  refresh_cipher text not null,
  access_cipher text not null,
  expires_at timestamptz not null
);
create table google_oauth_states (
  workspace_id uuid not null references workspaces(id),
  hash text not null,
  actor_id uuid not null references profiles(id),
  verifier text not null,
  capabilities text[] not null,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  primary key(workspace_id,hash)
);

create table gmail_threads (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  subject_id text not null,
  provider_thread_id text not null,
  lead_id uuid,
  manually_linked boolean not null default false,
  title text not null,
  last_message_at timestamptz not null,
  primary key (workspace_id,id),
  unique (workspace_id,subject_id,provider_thread_id),
  foreign key (workspace_id,lead_id) references leads(workspace_id,id)
);
create table gmail_messages (
  workspace_id uuid not null,
  thread_id uuid not null,
  subject_id text not null,
  provider_id text not null,
  activity_id uuid,
  sender text not null,
  recipients text[] not null,
  title text not null,
  body text not null,
  raw_mime text not null,
  eligible boolean not null default false,
  direction text not null check(direction in ('Incoming','Outgoing')),
  occurred_at timestamptz not null,
  primary key(workspace_id,subject_id,provider_id),
  foreign key(workspace_id,thread_id) references gmail_threads(workspace_id,id) on delete cascade,
  foreign key(workspace_id,activity_id) references activities(workspace_id,id) on delete set null (activity_id)
);
create index gmail_message_thread on gmail_messages(workspace_id,thread_id,occurred_at);

create table google_meetings (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  subject_id text not null,
  provider_event_id text not null,
  target_kind text not null check(target_kind in ('lead','deal','task')),
  target_id uuid not null,
  version int not null default 1,
  operation text not null default 'create' check(operation in ('create','update','cancel')),
  state text not null default 'Queued' check(state in ('Queued','Active','Cancelled','Failed','Unknown','Blocked')),
  details jsonb not null,
  error text,
  primary key(workspace_id,id),
  unique(workspace_id,subject_id,provider_event_id)
);
create table google_jobs (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  actor_id uuid not null references profiles(id),
  generation int not null,
  kind text not null check(kind in ('sync','send','meeting','revoke','reconcile')),
  version_id uuid,
  meeting_id uuid,
  state text not null default 'Queued' check(state in ('Queued','Running','Complete','Failed','Unknown','Blocked')),
  payload jsonb not null default '{}',
  result jsonb,
  error text,
  attempts int not null default 0,
  lease uuid,
  lease_until timestamptz,
  next_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  primary key(workspace_id,id),
  foreign key(workspace_id,version_id) references draft_versions(workspace_id,id) on delete cascade,
  foreign key(workspace_id,meeting_id) references google_meetings(workspace_id,id) on delete cascade
);
create unique index gmail_send_once on google_jobs(workspace_id,version_id) where kind='send';
create unique index google_single_sync on google_jobs(workspace_id) where kind='sync' and state in ('Queued','Running');
create unique index google_single_reconcile on google_jobs(workspace_id,version_id) where kind='reconcile' and state in ('Queued','Running');
create index google_job_queue on google_jobs(next_at) where state='Queued';
create index gmail_sent_provider on google_jobs(workspace_id,(result->>'messageId')) where kind='send' and state='Complete';

do $$ declare t text; begin
  foreach t in array array['google_connections','google_tokens','google_oauth_states','gmail_threads','gmail_messages','google_meetings','google_jobs'] loop
    execute format('alter table %I enable row level security',t);
  end loop;
end $$;
create policy google_connection_staff on google_connections for select to authenticated using (is_staff(workspace_id));
create policy google_connection_owner on google_connections for update to authenticated using (member_role(workspace_id)='owner');
create policy google_state_owner on google_oauth_states to authenticated using (member_role(workspace_id)='owner' and actor_id=auth.uid());
create policy google_threads_staff on gmail_threads to authenticated using (is_staff(workspace_id));
create policy google_mail_staff on gmail_messages for select to authenticated using (is_staff(workspace_id));
create policy google_meetings_staff on google_meetings to authenticated using (is_staff(workspace_id));
create policy google_jobs_staff on google_jobs for select to authenticated using (is_staff(workspace_id));
create policy google_jobs_add on google_jobs for insert to authenticated with check (is_staff(workspace_id) and actor_id=auth.uid());
grant select on google_connections,google_oauth_states,gmail_threads,google_meetings,google_jobs to authenticated;
grant select (workspace_id,thread_id,subject_id,provider_id,activity_id,sender,recipients,title,body,direction,occurred_at,eligible) on gmail_messages to authenticated;
grant insert on google_oauth_states,google_meetings,google_jobs to authenticated;
grant update (state,generation,analyze_incoming,error) on google_connections to authenticated;
grant update (consumed_at) on google_oauth_states to authenticated;
grant update (lead_id,manually_linked) on gmail_threads to authenticated;
grant update (version,operation,state,details,error) on google_meetings to authenticated;

create function save_google_grant(w uuid, account_subject text, account_email text, grants text[],
  refresh_secret text, access_secret text, expiry timestamptz) returns void language plpgsql security definer
set search_path=leadforge,pg_catalog as $$
begin
  if member_role(w) is distinct from 'owner' then raise insufficient_privilege; end if;
  insert into google_connections(workspace_id,actor_id,subject,email,capabilities,state)
    values(w,auth.uid(),account_subject,account_email,grants,'Connected')
    on conflict(workspace_id) do update set actor_id=excluded.actor_id,subject=excluded.subject,email=excluded.email,
      capabilities=excluded.capabilities,state='Connected',generation=google_connections.generation+1,error=null,next_sync_at=now(),
      history_id=case when google_connections.subject=excluded.subject then google_connections.history_id end,
      last_sync_at=case when google_connections.subject=excluded.subject then google_connections.last_sync_at end,
      analyze_incoming=false
      where google_connections.state='Disconnected';
  if not found then raise check_violation using message='Disconnect the existing Google account before connecting again.'; end if;
  insert into google_tokens values(w,refresh_secret,access_secret,expiry)
    on conflict(workspace_id) do update set refresh_cipher=excluded.refresh_cipher,access_cipher=excluded.access_cipher,expires_at=excluded.expires_at;
end $$;
revoke all on function save_google_grant(uuid,text,text,text[],text,text,timestamptz) from public;
grant execute on function save_google_grant(uuid,text,text,text[],text,text,timestamptz) to authenticated;

create policy google_mail_link on gmail_messages for update to authenticated using (is_staff(workspace_id));
grant update (activity_id) on gmail_messages to authenticated;

create function suppress_queued_gmail() returns trigger language plpgsql security definer
set search_path=leadforge,pg_catalog as $$
begin
  update google_jobs j set state='Blocked',finished_at=now(),error='This contact has opted out. Outreach is blocked.'
    from draft_versions v join drafts d on (d.workspace_id,d.id)=(v.workspace_id,v.draft_id)
    join leads l on (l.workspace_id,l.id)=(d.workspace_id,d.lead_id)
    where (j.workspace_id,j.version_id)=(v.workspace_id,v.id) and l.workspace_id=new.workspace_id
      and l.contact_id=new.id and j.kind='send' and j.state='Queued';
  return new;
end $$;
create trigger google_opt_out after update of permission on contacts for each row
  when (old.permission is distinct from new.permission and new.permission='Opted out')
  execute function suppress_queued_gmail();
