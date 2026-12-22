create table if not exists order_files (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  order_no text not null,
  file_name text not null,
  mime text not null,
  data text not null,
  created_at timestamptz not null default now()
);

create index if not exists order_files_plant_idx on order_files (plant_id, order_no);
