create table if not exists delivery_slips (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  work_order_id text not null references work_orders(id) on delete cascade,
  order_id text not null references orders(id) on delete cascade,
  from_date date not null,
  to_date date not null,
  reason text not null,
  note text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists delivery_slips_order_idx on delivery_slips (order_id, created_at desc);
