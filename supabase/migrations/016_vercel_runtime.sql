set search_path = leadforge, public;

alter table documents
  drop constraint documents_state_check,
  add constraint documents_state_check check (state in ('Uploading','Queued','Processing','Indexed','Failed','Deleting','Delete failed')),
  add column upload_expires_at timestamptz,
  add column expected_upload_bytes integer check (expected_upload_bytes between 1 and 8388608);
create index document_upload_expiry on documents(upload_expires_at) where state='Uploading';
grant select (upload_expires_at,expected_upload_bytes) on documents to authenticated;

create function can_upload_knowledge(object_name text) returns boolean language sql stable security definer
set search_path=leadforge,pg_catalog as $$
  select case when object_name ~ '^[a-f0-9-]{36}/[a-f0-9-]{36}$' then exists (
    select 1 from documents d join workspaces w on w.id=d.workspace_id
    where d.workspace_id::text=split_part(object_name,'/',1) and d.id::text=split_part(object_name,'/',2)
      and d.uploader_id=auth.uid() and d.state='Uploading' and d.upload_expires_at>statement_timestamp()
      and w.deleting_at is null and (w.public_demo_expires_at is null or w.public_demo_expires_at>statement_timestamp())
      and is_staff(d.workspace_id)
  ) else false end
$$;
revoke all on function can_upload_knowledge(text) from public;
grant execute on function can_upload_knowledge(text) to authenticated;

create table worker_leases (
  name text primary key,
  token uuid not null,
  expires_at timestamptz not null
);
alter table worker_leases enable row level security;
-- Local databases have no hosted worker role. Hosted setup grants it explicitly.
