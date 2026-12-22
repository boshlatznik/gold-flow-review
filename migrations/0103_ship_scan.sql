-- סריקת משטחים לטיוטת תעודת משלוח (משתמש, 19.10.2026). המשטח = תת־הפקע שעומדת ב"ממתין למשלוח" (work_orders).

-- טיוטת סריקה: אחת לכל משתמש. נשמרת בשרת — סגירת הדפדפן לא מוחקת אותה. הסריקה הראשונה קובעת לקוח, יעד ושפה
create table if not exists ship_scans (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null,
  user_name text not null default '',
  customer text not null default '',
  place_key text not null default '',
  place_label text not null default '',
  lang text not null default 'he',
  created_at timestamptz not null default now(),
  unique (plant_id, user_id)
);

-- משטח בטיוטה: wo_id ייחודי — אותו משטח לא יכול להיות בשתי טיוטות
create table if not exists ship_scan_pallets (
  wo_id text primary key references work_orders(id) on delete cascade,
  scan_id text not null references ship_scans(id) on delete cascade,
  plant_id text not null,
  added_at timestamptz not null default now()
);
create index if not exists ship_scan_pallets_scan_idx on ship_scan_pallets (scan_id, added_at);

-- המשטחים שיצאו בכל תעודה (מאחורי השורות). תעודה מבוטלת — המשטחים שלה חוזרים לממתין
create table if not exists delivery_pallets (
  delivery_id text not null references deliveries(id) on delete cascade,
  wo_id text not null references work_orders(id) on delete cascade,
  plant_id text not null,
  wo_no text not null default '',
  order_id text not null default '',
  qty integer not null default 0,
  cartons integer not null default 0,
  primary key (delivery_id, wo_id)
);
create index if not exists delivery_pallets_wo_idx on delivery_pallets (wo_id);

-- בשורת התעודה: מה שנסרק בפועל
alter table delivery_lines add column if not exists pallets integer not null default 0;
alter table delivery_lines add column if not exists cartons integer not null default 0;
alter table delivery_lines add column if not exists weight_kg numeric not null default 0;

-- משקל קרטון לפי מק״ט — נשאל פעם אחת ונשמר לפעם הבאה
create table if not exists pack_weights (
  plant_id text not null references plants(id) on delete cascade,
  item_code text not null,
  carton_kg numeric not null,
  set_at timestamptz not null default now(),
  set_by text not null default '',
  primary key (plant_id, item_code)
);
