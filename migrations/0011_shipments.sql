alter table plant_counters add column if not exists next_ship integer not null default 1;
alter table plant_counters add column if not exists ship_year integer not null default 2026;

create table if not exists deliveries (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  doc_no text not null,
  customer text not null,
  ship_address text not null default '',
  ship_note text not null default '',
  status text not null default 'draft',
  created_at timestamptz not null default now(),
  unique (plant_id, doc_no)
);

create index if not exists deliveries_plant_idx on deliveries (plant_id, created_at desc);

create table if not exists delivery_lines (
  id text primary key,
  delivery_id text not null references deliveries(id) on delete cascade,
  order_id text not null references orders(id),
  item_code text not null,
  description text not null,
  qty integer not null,
  order_no text not null default '',
  job_no text not null default ''
);

create index if not exists delivery_lines_doc_idx on delivery_lines (delivery_id);
