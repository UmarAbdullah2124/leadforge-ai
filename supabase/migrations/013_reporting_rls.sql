set search_path=leadforge,public;

create index memberships_by_user on memberships(user_id,workspace_id) include (role);

-- Uncorrelated policy subqueries can be evaluated once per statement.
create function visible_workspaces(staff_only boolean) returns setof uuid language sql stable security definer
set search_path=leadforge,pg_catalog as $$
  select m.workspace_id from memberships m join workspaces w on w.id=m.workspace_id
  where m.user_id=auth.uid() and w.deleting_at is null and (not staff_only or m.role in ('owner','manager'))
$$;
revoke all on function visible_workspaces(boolean) from public;
grant execute on function visible_workspaces(boolean) to authenticated;

do $$ declare item record;
begin
  for item in select * from (values ('leads','lead_scope'),('deals','deal_scope'),('tasks','task_scope')) as p(table_name,policy_name)
  loop
    execute format('drop policy %I on %I',item.policy_name,item.table_name);
    execute format('create policy record_read on %I for select to authenticated using (
      workspace_id in (select visible_workspaces(true)) or
      owner_id=(select auth.uid()) and workspace_id in (select visible_workspaces(false)))',item.table_name);
    execute format('create policy record_insert on %I for insert to authenticated with check (owns_record(workspace_id,owner_id))',item.table_name);
    execute format('create policy record_update on %I for update to authenticated using (owns_record(workspace_id,owner_id))
      with check (owns_record(workspace_id,owner_id))',item.table_name);
  end loop;
end $$;
