-- Run from the operator connection after the application migrations.
do $$ begin
  if not exists (select from pg_roles where rolname='lf_demo_provisioner') then
    create role lf_demo_provisioner nologin noinherit;
  end if;
end $$;

grant usage on schema leadforge to lf_demo_provisioner;
grant select,insert,update,delete on leadforge.demo_visitors to lf_demo_provisioner;
drop policy if exists demo_provision on leadforge.demo_visitors;
create policy demo_provision on leadforge.demo_visitors to lf_demo_provisioner using (true) with check (true);

grant select,insert,delete on leadforge.workspaces,leadforge.profiles to lf_demo_provisioner;
drop policy if exists demo_provision on leadforge.workspaces;
create policy demo_provision on leadforge.workspaces to lf_demo_provisioner using (
  public_demo_expires_at is not null and created_by=id
  and exists(select 1 from leadforge.demo_visitors v where v.id=workspaces.id and v.cleaned_at is null)
) with check (
  created_by=id and exists(select 1 from leadforge.demo_visitors v
    where v.id=workspaces.id and v.expires_at=workspaces.public_demo_expires_at and v.cleaned_at is null)
);
drop policy if exists demo_provision on leadforge.profiles;
create policy demo_provision on leadforge.profiles to lf_demo_provisioner using (
  email='visitor-'||id||'@demo.leadforge.example' and
  exists(select 1 from leadforge.demo_visitors v where v.id=profiles.id and v.cleaned_at is null)
);

do $$ declare t text; begin
  foreach t in array array['memberships','companies','contacts','leads','qualifications','activities',
    'deals','deal_history','tasks','documents']
  loop
    execute format('grant select,insert on leadforge.%I to lf_demo_provisioner',t);
    execute format('drop policy if exists demo_provision on leadforge.%I',t);
    execute format('create policy demo_provision on leadforge.%I to lf_demo_provisioner using (
      exists(select 1 from leadforge.workspaces w where w.id=%I.workspace_id and w.public_demo_expires_at is not null)
    )',t,t);
  end loop;
end $$;
