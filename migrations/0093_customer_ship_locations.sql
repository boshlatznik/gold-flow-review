-- מקומות אספקה של לקוח (עד 9) וכתובת למשלוח מסמכים (14.10.2026). בתעודת משלוח בוחרים מקום — הכתובת, איש הקשר והטלפון נכנסים לתעודה.
alter table customers add column if not exists docs_address text not null default '';

create table if not exists customer_ship_locations (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  customer_id text not null references customers(id) on delete cascade,
  seq integer not null default 1,
  label text not null default '',
  address text not null default '',
  contact_name text not null default '',
  contact_phone text not null default '',
  hours text not null default '',
  needs_coord boolean not null default false,
  coord_hours integer,
  customer_doc boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists customer_ship_locations_customer_idx on customer_ship_locations (customer_id, seq);

alter table deliveries add column if not exists ship_contact text not null default '';
alter table deliveries add column if not exists ship_phone text not null default '';
-- שעות קבלה / תיאום מראש / עם תעודה של הלקוח — שורה לנהג בתעודה
alter table deliveries add column if not exists ship_info text not null default '';
