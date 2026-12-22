create table if not exists daily_briefs (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  brief_date date not null,
  summary text not null,
  payload text not null,
  mailed_to text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists daily_briefs_plant_idx on daily_briefs (plant_id, brief_date desc);
