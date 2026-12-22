-- DISPATCH-V2, the later scope (the owner 1.12 via the CTO). 0323 ran on production in its first form (plan_pallets / plan_qty), and
-- the runner tracks files by name, so everything added after it lives here. Additive only.
-- שריון לפי כמות (the owner 1.12, דרך ה־CTO: "הצעד הבא של שריון המשטחים"): במקום תביעה על משטח מסוים לחלק משובץ (pallet_reservations kind part),
-- N משטחים או N יחידות של פקע שמורים למשאית ביום. הסריקה בהעמסה צורכת (כל משטח של הפקע נספר); משתחרר כשהשיבוץ משתנה, כשהחלק נלקח
-- לתעודה, או כשהיום עבר. לצד pallet_reservations, שנשאר לתעודות ולחלקים הישנים (לפי משטחים).
create table if not exists qty_reservations (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  order_id text not null references orders(id) on delete cascade,
  part integer not null default 1,
  day date not null,
  device_id text references driver_devices(id) on delete set null,
  pallets integer,
  qty integer,
  created_by text not null default '',
  created_at timestamptz not null default now(),
  released_at timestamptz,
  released_by text not null default '',
  release_reason text not null default '',
  constraint qty_reservations_positive check ((pallets is null or pallets > 0) and (qty is null or qty > 0) and (pallets is not null or qty is not null))
);
create unique index if not exists qty_reservations_one_active on qty_reservations (plant_id, order_id, part) where released_at is null;
create index if not exists qty_reservations_day_idx on qty_reservations (plant_id, day) where released_at is null;

-- משימות לנהג (the owner 1.12): תחנה שאינה משלוח ("לאסוף X מ־Y", "להחזיר צ׳ק"), עם הוראות, כתובת ואיש קשר לבחירה, ותוצאה (בוצע / לא בוצע,
-- הערה ותמונה). נגררת כמו כל תחנה. משימה עתידית: ליום מסוים, או "בפעם הבאה שאנחנו אצל הלקוח" / "באזור" — נכנסת למאגר של אותו יום לבד.
create table if not exists truck_tasks (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  title text not null,
  instructions text not null default '',
  customer text not null default '',
  address text not null default '',
  contact text not null default '',
  phone text not null default '',
  lat double precision,
  lng double precision,
  minutes integer not null default 10,
  -- מתי: יום (day), או בפעם הבאה אצל לקוח (when_customer) / באזור (when_area). שלושתם ריקים = כשיש מקום
  day date,
  when_customer text not null default '',
  when_area text not null default '',
  -- משובצת: יום ומשאית (assigned_day / device_id)
  assigned_day date,
  device_id text references driver_devices(id) on delete set null,
  status text not null default 'open' check (status in ('open', 'done', 'failed', 'cancelled')),
  result_note text not null default '',
  result_photo text not null default '',
  done_at timestamptz,
  done_by text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  constraint truck_tasks_minutes check (minutes between 1 and 600)
);
create index if not exists truck_tasks_open_idx on truck_tasks (plant_id, status, day);
create index if not exists truck_tasks_truck_idx on truck_tasks (plant_id, assigned_day, device_id);

-- שינוי בזמן אמת (the owner 1.12): כל שינוי של המשרד בסידור שהנהג כבר קיבל מעלה את המספר, והאפליקציה מציגה "המסלול עודכן"
alter table truck_day_plans add column if not exists revision integer not null default 0;
alter table truck_day_plans add column if not exists revised_at timestamptz;

-- התראת עצירה (the owner 1.12): משאית שעומדת הרבה זמן רחוק מתחנה מתוכננת. הסף למפעל, ברירת מחדל 20 דקות
alter table truck_settings add column if not exists stop_alert_minutes integer not null default 20;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'truck_settings_stop_alert_positive') then
    alter table truck_settings add constraint truck_settings_stop_alert_positive check (stop_alert_minutes between 5 and 600);
  end if;
end $$;
