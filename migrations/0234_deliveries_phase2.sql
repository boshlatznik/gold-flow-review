-- מודול המשלוחים, שלב 2 (בעלים 17.11: "תבנה את שלב 2, הבוט מתחיל לעבוד מחר בשעה 7 בבוקר"). כל יכולת — גם במסך וגם לבוט.

-- כרטיס הלקוח, לכל מקום אספקה: איך פורקים, רמפה, מגבלת רכב, הערות גישה, זמן פריקה קבוע (ריק = נלמד), טלפון לתיאום
alter table customer_ship_locations add column if not exists unload_equipment text not null default 'unknown';
alter table customer_ship_locations add column if not exists has_ramp text not null default 'unknown';
alter table customer_ship_locations add column if not exists max_vehicle text not null default '';
alter table customer_ship_locations add column if not exists access_notes text not null default '';
alter table customer_ship_locations add column if not exists unload_minutes integer;
alter table customer_ship_locations add column if not exists coord_phone text not null default '';

-- שינוי של ערך שכבר קיים בכרטיס (בעלים: הבוט ממלא רק שדה ריק; שינוי ערך קיים = הצעה שאדם מאשר)
create table if not exists card_proposals (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  location_id text not null references customer_ship_locations(id) on delete cascade,
  field text not null,
  old_value text not null default '',
  new_value text not null default '',
  reason text not null default '',
  by_name text not null default '',
  created_at timestamptz not null default now(),
  status text not null default 'pending',
  decided_at timestamptz,
  decided_by_name text not null default ''
);
create index if not exists card_proposals_open_idx on card_proposals (plant_id, status);

-- קיבולת לכל משאית: משאית 1 — 15 משטחים ועוד נגרר של 6; פיאט דוקאטו — 6, בלי נגרר
alter table driver_devices add column if not exists capacity_pallets integer not null default 15;
alter table driver_devices add column if not exists trailer_pallets integer not null default 0;

-- לכל משאית ביום: נגרר כן/לא, שם הנהג, הערה לכל תחנה (לפי key של התחנה)
alter table truck_day_plans add column if not exists trailer boolean not null default false;
alter table truck_day_plans add column if not exists driver_name text not null default '';
alter table truck_day_plans add column if not exists stop_notes jsonb not null default '{}'::jsonb;

-- "הועמס" לכל משטח ביום (במחסן, מהמסך או מהבוט)
create table if not exists pallet_loads (
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  wo_id text not null references work_orders(id) on delete cascade,
  device_id text,
  loaded_at timestamptz not null default now(),
  loaded_by text not null default '',
  primary key (day, wo_id)
);
create index if not exists pallet_loads_plant_day_idx on pallet_loads (plant_id, day);

-- תלונת לקוח: משימה מסוג complaint, עם הלקוח והתעודה (נספרת בדוח היומי)
alter table tasks add column if not exists kind text not null default '';
alter table tasks add column if not exists customer text not null default '';
alter table tasks add column if not exists delivery_id text;

-- הבוט מקבל את הרשאות שלב 2 (בעלים 17.11: סידור ואישור, העמסה, כרטיסים, הערות, תלונות). לא: "נמסרה" בלי חתימה
alter table logistics_bot alter column scopes set default '["read","feedback","plan","load","cards","notes","complaints"]'::jsonb;
update logistics_bot set scopes = '["read","feedback","plan","load","cards","notes","complaints"]'::jsonb;
