-- סידור יום לאפליקציית הנהג (בעלים 4.11 ו־9.11: "מפה תכנון נסיעה אוטומטית וכל הפרמטרים")
-- מיקום על המפה, פעם אחת למקום. כתובת שהשתנתה מאפסת אותו.
alter table customer_ship_locations add column if not exists lat double precision;
alter table customer_ship_locations add column if not exists lng double precision;
alter table customer_ship_locations add column if not exists geo_quality text not null default '';

-- התעודה זוכרת מאיזה מקום באה. אין מפתח זר: מקום שנמחק מהכרטיס לא נוגע בתעודה שכבר יצאה.
alter table deliveries add column if not exists ship_location_id text;
alter table deliveries add column if not exists ship_lat double precision;
alter table deliveries add column if not exists ship_lng double precision;
alter table deliveries add column if not exists ship_geo_quality text not null default '';
-- פער לפי שורה בחתימה: [{ item, sent, received, reason }]
alter table deliveries add column if not exists pod_gaps jsonb not null default '[]'::jsonb;

create table if not exists truck_settings (
  plant_id text primary key references plants(id) on delete cascade,
  depot_address text not null default '',
  depot_lat double precision,
  depot_lng double precision,
  start_minute integer not null default 450,
  end_minute integer not null default 1020,
  unload_minutes integer not null default 20,
  extra_note_minutes integer not null default 5
);

-- המשרד בוחר משאית לכל תעודה, ליום מסוים
create table if not exists truck_assignments (
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  delivery_id text not null references deliveries(id) on delete cascade,
  device_id text not null references driver_devices(id) on delete cascade,
  primary key (day, delivery_id)
);
create index if not exists truck_assignments_device_idx on truck_assignments (plant_id, day, device_id);

create table if not exists truck_day_plans (
  plant_id text not null references plants(id) on delete cascade,
  device_id text not null references driver_devices(id) on delete cascade,
  day date not null,
  status text not null default 'draft',
  stale boolean not null default false,
  manual boolean not null default false,
  traffic_warning boolean not null default false,
  stops jsonb not null default '[]'::jsonb,
  polyline text not null default '',
  start_at timestamptz,
  end_at timestamptz,
  computed_at timestamptz,
  approved_at timestamptz,
  approved_by_name text not null default '',
  primary key (device_id, day)
);

-- גבול קשיח בקוד: נספר לפני הקריאה לגוגל, גם אם היא נכשלת
create table if not exists route_usage (
  plant_id text not null references plants(id) on delete cascade,
  month text not null,
  stops integer not null default 0,
  geocodes integer not null default 0,
  primary key (plant_id, month)
);

-- קישור שיתוף מיקום שפג. במסד נשמר רק ה־hash.
create table if not exists truck_shares (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  device_id text not null references driver_devices(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index if not exists truck_shares_device_idx on truck_shares (device_id);

-- דיווח "אני חי" של אפליקציה שיודעת לשלוח אותו גם בעמידה, והתראה אחת ליום
alter table driver_devices add column if not exists heartbeat_at timestamptz;
alter table driver_devices add column if not exists silent_alert_day date;

-- צילומים מהטלפון, ב־Blob ולא במסד: [{ ref, kind, at }]
alter table deliveries add column if not exists pod_photos jsonb not null default '[]'::jsonb;
