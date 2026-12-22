create table if not exists pallets (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  source_wo_id text not null references work_orders(id) on delete cascade,
  dest_wo_id text references work_orders(id) on delete set null,
  pallet_no text not null,
  qty integer not null,
  from_center text not null,
  to_center text not null,
  kind text not null default 'split',
  copies integer not null default 1,
  with_logo boolean not null default true,
  operator_name text not null default '',
  machine_name text not null default '',
  customer text not null default '',
  order_no text not null default '',
  item_code text not null default '',
  description text not null default '',
  wo_no text not null default '',
  dest_wo_no text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists pallets_source_idx on pallets (source_wo_id);
