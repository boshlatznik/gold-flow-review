-- לוח בקרה של הרצפה (במקום "גרף ביצועים"). בלי חיבור למכונה ובלי OEE.
--   station_targets — יעד ידני לכל תחנה (שעות שהייה). בלי יעד: החציון של 90 יום, מסומן "יעד זמני".
--   control_alerts  — חריגה מהיעד: פעם אחת לפקע, לתחנה ולמדד ביום (לא התראה כפולה).
--   station_daily / floor_daily — צילום לילי: שהייה בכל תחנה, ומספרי הפס העליון (מול אתמול).

create table if not exists station_targets (
  plant_id text not null references plants(id) on delete cascade,
  center_id text not null,
  metric text not null default 'dwell_hours',
  target numeric not null,
  set_by text not null,
  set_by_name text not null default '',
  set_at timestamptz not null default now(),
  primary key (plant_id, center_id, metric)
);

create table if not exists control_alerts (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  work_order_id text not null references work_orders(id) on delete cascade,
  alert_day date not null,
  center_id text not null,
  metric text not null,
  actual numeric not null,
  target numeric not null,
  temporary boolean not null default false,
  created_at timestamptz not null default now(),
  unique (work_order_id, alert_day, center_id, metric)
);

create index if not exists control_alerts_day_idx on control_alerts (plant_id, alert_day);

create table if not exists station_daily (
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  center_id text not null,
  wip integer not null,
  entered integer not null,
  exited integer not null,
  dwell_median_hours numeric,
  primary key (plant_id, day, center_id)
);

create table if not exists floor_daily (
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  late integer not null,
  risk integer not null,
  shipped integer not null,
  waiting integer not null,
  primary key (plant_id, day)
);
