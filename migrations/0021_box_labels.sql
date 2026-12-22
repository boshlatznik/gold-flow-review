create table if not exists box_labels (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  work_order_id text not null references work_orders(id) on delete cascade,
  batch_id text not null,
  box_no integer not null,
  box_count integer not null,
  qty integer not null,
  units_per_box integer not null,
  center_id text not null,
  code text not null unique,
  operator_name text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists box_labels_wo_idx on box_labels (work_order_id, created_at);
