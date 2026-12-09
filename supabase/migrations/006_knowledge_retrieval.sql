create schema if not exists extensions;
create extension if not exists vector with schema extensions;
grant usage on schema extensions to authenticated;
set search_path = leadforge, public, extensions;

alter table documents
  alter column body drop not null,
  drop constraint documents_state_check,
  add constraint documents_state_check check (state in ('Queued','Processing','Indexed','Failed','Deleting','Delete failed')),
  add column visibility text not null default 'workspace' check (visibility in ('workspace','staff')),
  add column content_hash text,
  add column upload_bytes bytea,
  add column stored boolean not null default false,
  add column media_type text not null default 'text/plain',
  add column claim_id uuid,
  add column lease_until timestamptz,
  add column page_count integer;

create unique index document_duplicate on documents(workspace_id,visibility,content_hash)
  where content_hash is not null and state not in ('Deleting','Delete failed');
create index document_recovery on documents(lease_until) where state='Processing';

alter table document_chunks
  add column page integer,
  add column content_hash text,
  add column embedding vector(384),
  add column embedding_model text,
  add constraint chunk_embedding_metadata check ((embedding is null) = (embedding_model is null));
create index document_embedding_cache on document_chunks(workspace_id,document_id,embedding_model,content_hash)
  where embedding is not null;

alter table draft_versions
  add column knowledge_sources jsonb not null default '[]',
  add column knowledge_sufficient boolean;

drop policy documents_read on documents;
create policy documents_read on documents for select to authenticated using (
  member_role(workspace_id) is not null and (visibility='workspace' or is_staff(workspace_id))
);
drop policy documents_retry on documents;
create policy documents_manage on documents for update to authenticated
  using (is_staff(workspace_id)) with check (is_staff(workspace_id));
drop policy chunks_read on document_chunks;
create policy chunks_read on document_chunks for select to authenticated using (
  exists (select 1 from documents d where (d.workspace_id,d.id)=(document_chunks.workspace_id,document_chunks.document_id)
    and d.state='Indexed')
);
revoke select on documents from authenticated;
grant select (workspace_id,id,name,state,error,created_at,visibility,content_hash,stored,page_count) on documents to authenticated;
