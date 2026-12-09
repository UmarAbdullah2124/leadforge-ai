set search_path=leadforge,public;

create index lead_newest_page on leads(workspace_id,created_on desc,id);

-- Owners and managers see the workspace. Representatives see their assigned records.
-- A single membership lookup resolves both cases before applying row policies.
create or replace function owns_record(w uuid,owner uuid) returns boolean
language sql stable security definer set search_path=leadforge,pg_catalog as $$
  select coalesce((select role in ('owner','manager') or owner=auth.uid()
    from memberships where workspace_id=w and user_id=auth.uid()),false)
$$;
