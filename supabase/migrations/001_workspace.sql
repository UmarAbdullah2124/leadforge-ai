create schema if not exists leadforge;
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
end $$;
create schema if not exists auth;
do $$ begin
  if to_regprocedure('auth.uid()') is null then
    execute 'create function auth.uid() returns uuid language sql stable as $fn$
      select nullif(current_setting(''request.jwt.claim.sub'', true), '''')::uuid
    $fn$';
  end if;
end $$;
grant usage on schema auth, leadforge to authenticated;
set search_path = leadforge, public;

create table profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text not null,
  email text not null
);
create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  timezone text not null default 'Asia/Karachi',
  demo_date date,
  created_by uuid not null references profiles(id)
);
create table memberships (
  workspace_id uuid not null references workspaces(id),
  user_id uuid not null references profiles(id),
  role text not null check (role in ('owner','manager','representative')),
  primary key (workspace_id,user_id)
);
create table invitations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id),
  email text not null,
  role text not null check (role in ('manager','representative')),
  token_hash text not null unique,
  expires_at timestamptz not null default now() + interval '7 days',
  used_at timestamptz
);
create table companies (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  name text not null,
  website text,
  notes text not null default '',
  primary key (workspace_id,id),
  unique (workspace_id,name)
);
create table contacts (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  company_id uuid not null,
  name text not null,
  email text not null check (email = lower(btrim(email))),
  title text,
  phone text,
  notes text not null default '',
  permission text not null default 'Unknown' check (permission in ('Permitted','Opted out','Unknown')),
  primary key (workspace_id,id),
  unique (workspace_id,email),
  foreign key (workspace_id,company_id) references companies(workspace_id,id)
);
create table leads (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  contact_id uuid not null,
  owner_id uuid not null references profiles(id),
  source text not null,
  status text not null default 'New' check (status in ('New','Qualified','Disqualified','Archived')),
  created_on date not null,
  brief text not null default '',
  brief_ref text not null default 'Project brief',
  confirmed jsonb not null default '{}',
  primary key (workspace_id,id),
  unique (workspace_id,contact_id),
  foreign key (workspace_id,contact_id) references contacts(workspace_id,id)
);
create table activities (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  lead_id uuid not null,
  title text not null,
  body text not null,
  source text not null,
  source_ref text,
  date date not null,
  occurred_at timestamptz not null default now(),
  actor_id uuid references profiles(id),
  primary key (workspace_id,id),
  foreign key (workspace_id,lead_id) references leads(workspace_id,id)
);
create table qualifications (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  lead_id uuid not null,
  result jsonb not null,
  total numeric(6,2) not null check (total between 0 and 100),
  override_score numeric(6,2) check (override_score between 0 and 100),
  override_reason text,
  reviewer_id uuid references profiles(id),
  decisions jsonb,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (workspace_id,id),
  foreign key (workspace_id,lead_id) references leads(workspace_id,id)
);
create table deals (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  lead_id uuid not null,
  owner_id uuid not null references profiles(id),
  title text not null,
  amount numeric(14,2) not null check (amount >= 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  stage text not null default 'Qualified' check (stage in ('Qualified','Proposal','Negotiation','Won','Lost')),
  probability numeric(5,4) not null default .3 check (probability between 0 and 1),
  created_on date not null,
  stage_entered date not null,
  expected_close date,
  closed_on date,
  reason text,
  version integer not null default 1,
  primary key (workspace_id,id),
  unique (workspace_id,lead_id),
  foreign key (workspace_id,lead_id) references leads(workspace_id,id),
  check ((stage in ('Won','Lost')) = (closed_on is not null))
);
create table deal_history (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  deal_id uuid not null,
  from_stage text,
  stage text not null,
  actor_id uuid not null references profiles(id),
  moved_on date not null,
  moved_at timestamptz not null default now(),
  reason text,
  primary key (workspace_id,id),
  foreign key (workspace_id,deal_id) references deals(workspace_id,id)
);
create table tasks (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  lead_id uuid,
  deal_id uuid,
  owner_id uuid not null references profiles(id),
  title text not null,
  priority text not null check (priority in ('High','Medium','Low')),
  due date not null,
  created_on date not null,
  completed_on date,
  completed_at timestamptz,
  primary key (workspace_id,id),
  foreign key (workspace_id,lead_id) references leads(workspace_id,id),
  foreign key (workspace_id,deal_id) references deals(workspace_id,id)
);
create table drafts (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  lead_id uuid not null,
  owner_id uuid not null references profiles(id),
  created_at timestamptz not null default now(),
  primary key (workspace_id,id),
  foreign key (workspace_id,lead_id) references leads(workspace_id,id)
);
create table draft_versions (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  draft_id uuid not null,
  version integer not null,
  recipient text not null,
  subject text not null,
  body text not null,
  purpose text not null,
  tone text not null,
  channel text not null,
  sources jsonb not null default '[]',
  provider text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id,id),
  unique (workspace_id,draft_id,version),
  foreign key (workspace_id,draft_id) references drafts(workspace_id,id)
);
create table approvals (
  workspace_id uuid not null references workspaces(id),
  version_id uuid not null,
  actor_id uuid not null references profiles(id),
  action text not null,
  approved_at timestamptz not null default now(),
  primary key (workspace_id,version_id,action),
  foreign key (workspace_id,version_id) references draft_versions(workspace_id,id)
);
create table deliveries (
  workspace_id uuid not null references workspaces(id),
  version_id uuid not null,
  actor_id uuid not null references profiles(id),
  status text not null check (status = 'Simulated'),
  delivered_at timestamptz not null default now(),
  primary key (workspace_id,version_id),
  foreign key (workspace_id,version_id) references draft_versions(workspace_id,id)
);
create table idempotency (
  workspace_id uuid not null references workspaces(id),
  actor_id uuid not null references profiles(id),
  operation text not null,
  key text not null,
  fingerprint text not null,
  response jsonb,
  primary key (workspace_id,actor_id,operation,key)
);
create table audit (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  actor_id uuid not null references profiles(id),
  action text not null,
  entity_id uuid,
  details jsonb not null default '{}',
  created_at timestamptz not null default now(),
  primary key (workspace_id,id)
);
create table jobs (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  actor_id uuid not null references profiles(id),
  lead_id uuid not null,
  kind text not null check (kind in ('qualify','draft')),
  payload jsonb not null default '{}',
  state text not null default 'queued' check (state in ('queued','running','complete','failed')),
  result jsonb,
  error text,
  attempts integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id,id),
  foreign key (workspace_id,lead_id) references leads(workspace_id,id)
);
create table outbox (
  workspace_id uuid not null,
  job_id uuid not null,
  dispatched_at timestamptz,
  primary key (workspace_id,job_id),
  foreign key (workspace_id,job_id) references jobs(workspace_id,id)
);
create table ai_usage (
  workspace_id uuid not null,
  job_id uuid not null,
  provider text not null,
  state text not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id,job_id),
  foreign key (workspace_id,job_id) references jobs(workspace_id,id)
);

create index on leads(workspace_id,status,created_on,id);
create index on leads(workspace_id,owner_id);
create index on deals(workspace_id,stage,closed_on);
create index on tasks(workspace_id,due,completed_on);
create index on tasks(workspace_id,owner_id);
create index on activities(workspace_id,lead_id,date desc,occurred_at desc);
create index on qualifications(workspace_id,lead_id,created_at desc);
create index on deal_history(workspace_id,deal_id,moved_on);
create index on jobs(workspace_id,created_at);
create index on outbox(dispatched_at) where dispatched_at is null;

create function member_role(w uuid) returns text language sql stable security definer
set search_path = leadforge, pg_catalog as $$
  select role from memberships where workspace_id=w and user_id=auth.uid()
$$;
create function is_staff(w uuid) returns boolean language sql stable
set search_path = leadforge, pg_catalog as $$ select coalesce(member_role(w) in ('owner','manager'),false) $$;
create function owns_record(w uuid, owner uuid) returns boolean language sql stable
set search_path = leadforge, pg_catalog as $$ select member_role(w) is not null and (owner=auth.uid() or is_staff(w)) $$;
revoke all on function member_role(uuid), is_staff(uuid), owns_record(uuid,uuid) from public;
grant execute on function member_role(uuid), is_staff(uuid), owns_record(uuid,uuid) to authenticated;

do $$ declare t text; begin
  foreach t in array array['profiles','workspaces','memberships','invitations','companies','contacts','leads','activities','qualifications','deals','deal_history','tasks','drafts','draft_versions','approvals','deliveries','idempotency','audit','jobs','outbox','ai_usage'] loop
    execute format('alter table %I enable row level security',t);
  end loop;
end $$;

create policy profiles_read on profiles for select to authenticated using (
  id=auth.uid() or exists (select 1 from memberships m where m.user_id=id and member_role(m.workspace_id) is not null)
);
create policy workspaces_read on workspaces for select to authenticated using (member_role(id) is not null);
create policy workspaces_edit on workspaces for update to authenticated using (member_role(id)='owner');
create policy membership_read on memberships for select to authenticated using (member_role(workspace_id) is not null);
create policy membership_edit on memberships for update to authenticated using (member_role(workspace_id)='owner');
create policy membership_remove on memberships for delete to authenticated using (member_role(workspace_id)='owner');
create policy invite_owner on invitations to authenticated using (member_role(workspace_id)='owner') with check (member_role(workspace_id)='owner');
create policy company_read on companies for select to authenticated using (member_role(workspace_id) is not null);
create policy company_add on companies for insert to authenticated with check (member_role(workspace_id) is not null);
create policy company_edit on companies for update to authenticated using (is_staff(workspace_id) or exists (
  select 1 from contacts c join leads l on l.workspace_id=c.workspace_id and l.contact_id=c.id
  where c.workspace_id=companies.workspace_id and c.company_id=companies.id and l.owner_id=auth.uid()
));
create policy contact_read on contacts for select to authenticated using (member_role(workspace_id) is not null);
create policy contact_add on contacts for insert to authenticated with check (member_role(workspace_id) is not null);
create policy contact_edit on contacts for update to authenticated using (is_staff(workspace_id) or exists (
  select 1 from leads l where l.workspace_id=contacts.workspace_id and l.contact_id=contacts.id and l.owner_id=auth.uid()
));
create policy lead_scope on leads to authenticated using (owns_record(workspace_id,owner_id)) with check (owns_record(workspace_id,owner_id));
create policy deal_scope on deals to authenticated using (owns_record(workspace_id,owner_id)) with check (owns_record(workspace_id,owner_id));
create policy task_scope on tasks to authenticated using (owns_record(workspace_id,owner_id)) with check (owns_record(workspace_id,owner_id));
create policy draft_scope on drafts to authenticated using (
  exists (select 1 from leads l where l.workspace_id=drafts.workspace_id and l.id=drafts.lead_id)
);
do $$ declare t text; begin
  foreach t in array array['activities','qualifications','jobs'] loop
    execute format('create policy lead_scope on %I to authenticated using (exists (select 1 from leads l where l.workspace_id=%I.workspace_id and l.id=%I.lead_id))',t,t,t);
  end loop;
end $$;
create policy stage_history_scope on deal_history to authenticated using (
  exists (select 1 from deals d where d.workspace_id=deal_history.workspace_id and d.id=deal_history.deal_id)
);
create policy version_scope on draft_versions to authenticated using (
  exists (select 1 from drafts d where d.workspace_id=draft_versions.workspace_id and d.id=draft_versions.draft_id)
);
create policy approval_read on approvals for select to authenticated using (
  exists (select 1 from draft_versions v where v.workspace_id=approvals.workspace_id and v.id=approvals.version_id)
);
create policy approval_add on approvals for insert to authenticated with check (is_staff(workspace_id) and actor_id=auth.uid());
create policy delivery_scope on deliveries to authenticated using (
  exists (select 1 from draft_versions v where v.workspace_id=deliveries.workspace_id and v.id=deliveries.version_id)
);
create policy request_scope on idempotency to authenticated using (member_role(workspace_id) is not null and actor_id=auth.uid());
create policy audit_read on audit for select to authenticated using (is_staff(workspace_id));
create policy audit_add on audit for insert to authenticated with check (member_role(workspace_id) is not null and actor_id=auth.uid());
create policy outbox_add on outbox for insert to authenticated with check (
  exists (select 1 from jobs j where j.workspace_id=outbox.workspace_id and j.id=outbox.job_id and j.actor_id=auth.uid())
);
create policy usage_read on ai_usage for select to authenticated using (is_staff(workspace_id));

grant select on all tables in schema leadforge to authenticated;
grant insert,update on companies,contacts,leads,deals,tasks,idempotency to authenticated;
grant update on workspaces,memberships,qualifications,jobs to authenticated;
grant delete on memberships to authenticated;
grant insert on invitations,activities,drafts,draft_versions,approvals,deliveries,deal_history,audit,jobs,outbox to authenticated;
grant update on invitations to authenticated;
