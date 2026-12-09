set search_path = leadforge, public;

create function preserve_outreach_opt_out() returns trigger
language plpgsql set search_path = pg_catalog as $$
begin
  if old.permission = 'Opted out' and new.permission <> old.permission then
    raise check_violation using
      message = 'An opted-out contact cannot be re-enabled through an edit.',
      constraint = 'contact_opt_out_locked';
  end if;
  return new;
end;
$$;

create trigger preserve_outreach_opt_out
before update of permission on contacts
for each row execute function preserve_outreach_opt_out();
