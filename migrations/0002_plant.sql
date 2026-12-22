create table if not exists plants (
  id text primary key,
  name text not null,
  created_at timestamptz not null default now()
);

create table if not exists members (
  user_id text primary key references "user"(id) on delete cascade,
  plant_id text not null references plants(id) on delete cascade,
  display_name text not null,
  role text not null check (role in ('manager', 'operator')),
  created_at timestamptz not null default now()
);

create index if not exists members_plant_idx on members (plant_id);

create table if not exists machines (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  center_id text not null,
  name text not null,
  active boolean not null default true
);

create index if not exists machines_plant_idx on machines (plant_id);

create table if not exists machine_grants (
  user_id text not null references "user"(id) on delete cascade,
  machine_id text not null references machines(id) on delete cascade,
  primary key (user_id, machine_id)
);

create table if not exists orders (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  job_no text not null,
  order_no text not null,
  customer text not null,
  item_code text not null,
  description text not null,
  details text not null default '',
  qty_ordered integer not null,
  per_sheet integer not null default 1,
  qty_for_wo integer not null,
  gross_qty integer not null,
  due_date date not null,
  job_type text not null default 'רגיל',
  units_per_hour integer not null default 0,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (plant_id, job_no)
);

create index if not exists orders_plant_idx on orders (plant_id);

create table if not exists work_orders (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  wo_no text not null,
  order_id text not null references orders(id) on delete cascade,
  qty integer not null,
  gross_qty integer not null,
  job_type text not null default 'רגיל',
  linked text not null default '',
  status text not null,
  created_by text not null,
  created_at timestamptz not null default now(),
  unique (plant_id, wo_no)
);

create index if not exists work_orders_plant_idx on work_orders (plant_id);
create index if not exists work_orders_order_idx on work_orders (order_id);

create table if not exists route_steps (
  id text primary key,
  work_order_id text not null references work_orders(id) on delete cascade,
  seq integer not null,
  center_id text not null,
  status text not null,
  unique (work_order_id, seq)
);

create index if not exists route_steps_wo_idx on route_steps (work_order_id);

create table if not exists runs (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  work_order_id text not null references work_orders(id) on delete cascade,
  step_id text not null references route_steps(id) on delete cascade,
  machine_id text not null references machines(id),
  operator_id text not null references "user"(id),
  phase text not null,
  good_qty integer not null default 0,
  scrap_qty integer not null default 0,
  started_at timestamptz not null default now(),
  setup_done_at timestamptz,
  finished_at timestamptz
);

create index if not exists runs_step_idx on runs (step_id);
create index if not exists runs_machine_idx on runs (machine_id);

create unique index if not exists runs_one_active_step
  on runs (step_id) where phase in ('setup', 'run');

create unique index if not exists runs_one_active_machine
  on runs (machine_id) where phase in ('setup', 'run');
