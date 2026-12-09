set search_path=leadforge,public;

alter table workspaces add column deleting_at timestamptz;
alter table profiles add column erased_at timestamptz;
-- Retain a pseudonymous profile key for shared CRM and audit foreign keys after Auth erasure.
alter table profiles drop constraint profiles_id_fkey;

create or replace function member_role(w uuid) returns text language sql stable security definer
set search_path=leadforge,pg_catalog as $$
  select m.role from memberships m join workspaces ws on ws.id=m.workspace_id
  where m.workspace_id=w and m.user_id=auth.uid() and ws.deleting_at is null
$$;
create or replace function owns_record(w uuid,owner uuid) returns boolean language sql stable security definer
set search_path=leadforge,pg_catalog as $$
  select coalesce((select m.role in ('owner','manager') or owner=auth.uid()
    from memberships m join workspaces ws on ws.id=m.workspace_id
    where m.workspace_id=w and m.user_id=auth.uid() and ws.deleting_at is null),false)
$$;

-- Only direct tenant ownership edges cascade. Cross-record constraints still protect normal writes.
do $$ declare fk record;
begin
  for fk in select conrelid::regclass as relation,conname from pg_constraint
    where confrelid='leadforge.workspaces'::regclass and contype='f' and conkey=array[
      (select attnum from pg_attribute where attrelid=conrelid and attname='workspace_id')]::smallint[]
  loop
    execute format('alter table %s drop constraint %I, add constraint %I foreign key(workspace_id) references leadforge.workspaces(id) on delete cascade',
      fk.relation,fk.conname,fk.conname);
  end loop;
end $$;

create table workspace_erasure (
  workspace_id uuid primary key,
  requester uuid not null,
  state text not null default 'Queued' check(state in ('Queued','Retrying','Failed','Complete')),
  attempts int not null default 0,
  next_at timestamptz not null default now(),
  requested_at timestamptz not null default now(),
  completed_at timestamptz,
  error text
);
alter table workspace_erasure enable row level security;
create index workspace_erasure_pending on workspace_erasure(next_at) where state in ('Queued','Retrying');

create index audit_entity_action on audit(workspace_id,entity_id,action,created_at desc);
