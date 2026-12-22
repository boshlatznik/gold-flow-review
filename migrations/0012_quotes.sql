alter table plant_counters add column if not exists next_quote integer not null default 1;
alter table plant_counters add column if not exists quote_year integer not null default 2026;
alter table orders add column if not exists quote_id text;

create table if not exists quotes (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  quote_no text not null,
  customer text not null default '',
  item_code text not null default '',
  description text not null default '',
  payload text not null,
  total numeric not null default 0,
  unit_price numeric not null default 0,
  order_id text,
  created_at timestamptz not null default now(),
  unique (plant_id, quote_no)
);

create index if not exists quotes_plant_idx on quotes (plant_id, created_at desc);
