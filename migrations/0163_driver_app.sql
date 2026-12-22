-- אפליקציית הנהג (בעלים 4.11: "תבנה אם צריך נתקן"): טלפון שמנהל חיבר, חתימה שסוגרת תעודה, ונקודת מיקום כל 5 דקות בנסיעה.
create table if not exists driver_devices (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  name text not null,
  token_hash text unique,
  pair_code text unique,
  pair_expires timestamptz,
  created_by text not null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  last_seen timestamptz,
  revoked_at timestamptz
);
create index if not exists driver_devices_plant_idx on driver_devices (plant_id);

create table if not exists truck_points (
  device_id text not null references driver_devices(id) on delete cascade,
  plant_id text not null references plants(id) on delete cascade,
  at timestamptz not null,
  lat double precision not null,
  lng double precision not null,
  accuracy real,
  speed real,
  battery smallint,
  primary key (device_id, at)
);
create index if not exists truck_points_age_idx on truck_points (plant_id, at);

alter table deliveries add column if not exists pod_signer text not null default '';
alter table deliveries add column if not exists pod_signed_at timestamptz;
alter table deliveries add column if not exists pod_lat double precision;
alter table deliveries add column if not exists pod_lng double precision;
alter table deliveries add column if not exists pod_accuracy real;
alter table deliveries add column if not exists pod_method text not null default '';
alter table deliveries add column if not exists pod_device_id text;
-- הפקעות שהחתימה סגרה, כדי ש"ביטול קבלה" יפתח בדיוק אותן
alter table deliveries add column if not exists pod_closed_wos jsonb not null default '[]'::jsonb;
