set search_path = leadforge, public;

alter table activities add column direction text check (direction in ('Incoming','Outgoing'));

alter table jobs drop constraint jobs_kind_check;
alter table jobs add column activity_id uuid;
alter table jobs add foreign key (workspace_id,activity_id) references activities(workspace_id,id);
alter table jobs add constraint jobs_kind_check check (
  (kind in ('qualify','draft') and activity_id is null) or (kind='reply_extract' and activity_id is not null)
);
create unique index jobs_active_reply on jobs(workspace_id,activity_id)
  where activity_id is not null and state<>'failed';

revoke insert,update on jobs from authenticated;
grant insert (workspace_id,actor_id,lead_id,kind,payload,activity_id) on jobs to authenticated;
create policy job_submit on jobs as restrictive for insert to authenticated with check (
  actor_id=auth.uid() and (activity_id is null or exists (
    select 1 from activities a where a.workspace_id=jobs.workspace_id and a.id=jobs.activity_id and a.lead_id=jobs.lead_id
      and (a.direction='Incoming' or (a.direction is null and a.source='Incoming email'))
  ))
);

create table reply_reviews (
  workspace_id uuid not null,
  job_id uuid not null,
  reviewer_id uuid not null references profiles(id),
  fields text[] not null check (cardinality(fields)>0 and fields <@ array['requirements','budget','timeline','objections']),
  reviewed_at timestamptz not null default now(),
  primary key (workspace_id,job_id),
  foreign key (workspace_id,job_id) references jobs(workspace_id,id)
);
alter table reply_reviews enable row level security;
create policy reply_review_read on reply_reviews for select to authenticated using (
  exists (select 1 from jobs j where j.workspace_id=reply_reviews.workspace_id and j.id=reply_reviews.job_id)
);
create policy reply_review_add on reply_reviews for insert to authenticated with check (
  reviewer_id=auth.uid() and exists (select 1 from jobs j
    where j.workspace_id=reply_reviews.workspace_id and j.id=reply_reviews.job_id and j.kind='reply_extract' and j.state='complete')
);
grant select,insert on reply_reviews to authenticated;
