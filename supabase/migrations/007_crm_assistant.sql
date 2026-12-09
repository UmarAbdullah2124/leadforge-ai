set search_path = leadforge, public;

create table assistant_turns (
  workspace_id uuid not null references workspaces(id),
  id uuid not null default gen_random_uuid(),
  actor_id uuid not null references profiles(id),
  question text not null check (length(question) between 2 and 400),
  reply jsonb not null,
  trace jsonb not null,
  created_at timestamptz not null default now(),
  primary key (workspace_id,id),
  unique (workspace_id,id,actor_id)
);
create index assistant_history on assistant_turns(workspace_id,actor_id,created_at desc,id);

create table assistant_actions (
  workspace_id uuid not null,
  id uuid not null default gen_random_uuid(),
  turn_id uuid not null,
  actor_id uuid not null,
  proposal jsonb not null,
  preview jsonb not null,
  snapshot text,
  state text not null default 'pending' check (state in ('pending','confirmed','rejected')),
  result jsonb,
  decided_at timestamptz,
  primary key (workspace_id,id),
  unique (workspace_id,turn_id,actor_id),
  foreign key (workspace_id,turn_id,actor_id) references assistant_turns(workspace_id,id,actor_id) on delete cascade,
  check ((state='pending')=(decided_at is null)),
  check ((state='confirmed')=(result is not null))
);

alter table assistant_turns enable row level security;
alter table assistant_actions enable row level security;
create policy assistant_turn_scope on assistant_turns to authenticated using (
  actor_id=auth.uid() and member_role(workspace_id) is not null
);
create policy assistant_action_scope on assistant_actions to authenticated using (
  actor_id=auth.uid() and member_role(workspace_id) is not null
);
grant select,insert on assistant_turns,assistant_actions to authenticated;
grant update (state,result,decided_at) on assistant_actions to authenticated;
