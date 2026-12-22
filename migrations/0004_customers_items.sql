create table if not exists customers (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  name text not null,
  customer_no text not null default '',
  tax_id text not null default '',
  contact text not null default '',
  phone text not null default '',
  email text not null default '',
  address text not null default '',
  city text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists customers_plant_name_uidx on customers (plant_id, name);
create index if not exists customers_plant_idx on customers (plant_id);

create table if not exists items (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  customer_id text references customers(id) on delete set null,
  item_code text not null,
  barcode text not null default '',
  description text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists items_plant_code_uidx on items (plant_id, item_code);
create index if not exists items_plant_idx on items (plant_id);

insert into customers (id, plant_id, name)
select plant_id || ':' || customer, plant_id, customer
from orders
where customer <> ''
group by plant_id, customer
on conflict (plant_id, name) do nothing;

insert into items (id, plant_id, item_code, description)
select plant_id || ':' || item_code, plant_id, item_code, max(description)
from orders
where item_code <> '' and item_code <> '—'
group by plant_id, item_code
on conflict (plant_id, item_code) do nothing;
