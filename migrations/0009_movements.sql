create table if not exists movements (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  work_order_id text not null references work_orders(id) on delete cascade,
  kind text not null,
  summary text not null,
  actor_id text not null,
  snapshot text not null,
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by text
);

create index if not exists movements_wo_idx on movements (work_order_id, created_at desc);
