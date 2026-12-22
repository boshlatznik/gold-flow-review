create table if not exists printers (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  name text not null,
  queue_name text not null,
  location text not null default '',
  active boolean not null default true,
  unique (plant_id, queue_name)
);

create index if not exists printers_plant_idx on printers (plant_id);

create table if not exists station_printers (
  plant_id text not null references plants(id) on delete cascade,
  center_id text not null,
  printer_id text not null references printers(id) on delete cascade,
  primary key (plant_id, center_id)
);

create table if not exists print_jobs (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  printer_id text not null references printers(id),
  pallet_id text,
  center_id text not null,
  copies integer not null default 1,
  status text not null default 'queued',
  detail text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists print_jobs_plant_idx on print_jobs (plant_id, created_at desc);
