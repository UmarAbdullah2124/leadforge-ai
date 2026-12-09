alter table leadforge.leads drop constraint leads_status_check;
alter table leadforge.leads add constraint leads_status_check
  check (status in ('New','Contacted','Qualified','Disqualified','Archived'));
