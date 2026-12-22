alter table work_orders add column if not exists sheet_ups integer not null default 0;

create table if not exists wo_parts (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  parent_wo_id text not null references work_orders(id) on delete cascade,
  order_id text not null references orders(id),
  child_wo_id text,
  item_code text not null,
  description text not null,
  qty integer not null,
  ups integer not null,
  after_route text not null default '[]'
);

create index if not exists wo_parts_parent_idx on wo_parts (parent_wo_id);
