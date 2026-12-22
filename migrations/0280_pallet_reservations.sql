-- LOGIX שלב 1, מצב צל (תוכנית audit/LOGIX-plan-for-GPT.md, "מודל הנתונים"): שריון משטח. שורה לכל תביעה על משטח —
-- של חלק פקע בלוח הסידור (kind part) או של תעודה שהונפקה (kind note). תביעה פעילה אחת לכל משטח (released_at ריק).
-- תוספת בלבד: טבלה חדשה. אף מסך עוד לא קורא ממנה; נכתבת רק כשהמתג logix.shadow דולק במפעל (plant_modules), וכבוי כברירת מחדל.
-- pallet_id = work_orders.id של המשטח (כל משטח הוא רשומה משלו, 245353/2). בלי מפתח זר לפקעות ולתעודות, כדי שמחיקה או ביטול שם
-- לא ייחסמו ולא ישתנו בגלל הטבלה הזו.
create table if not exists pallet_reservations (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  pallet_id text not null,
  order_id text not null,
  part integer,
  day date,
  device_id text,
  delivery_id text,
  kind text not null check (kind in ('part', 'note')),
  created_by text not null default '',
  created_at timestamptz not null default now(),
  released_at timestamptz,
  released_by text,
  release_reason text
);

-- תביעה פעילה אחת לכל משטח: השנייה נדחית
create unique index if not exists pallet_reservations_one_active on pallet_reservations (pallet_id) where released_at is null;
create index if not exists pallet_reservations_order_idx on pallet_reservations (plant_id, order_id) where released_at is null;
create index if not exists pallet_reservations_delivery_idx on pallet_reservations (delivery_id) where delivery_id is not null;
