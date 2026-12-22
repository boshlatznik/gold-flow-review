-- תכנון שבוע (בעלים 10.11: "לראות ימים קדימה ולתכנן מתוך הממתין למשלוח וגם מתוך פקעות הייצור").
-- הזמנה ששובצה ליום ולמשאית לפני שיש לה תעודה. כשמנפיקים לה תעודה, השיבוץ עובר לתעודה באותו יום ובאותה משאית, והשורה נמחקת.
create table if not exists truck_planned_jobs (
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  order_id text not null references orders(id) on delete cascade,
  device_id text not null references driver_devices(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (plant_id, order_id)
);
create index if not exists truck_planned_jobs_day_idx on truck_planned_jobs (plant_id, day, device_id);
