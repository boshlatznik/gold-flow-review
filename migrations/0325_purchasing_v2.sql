-- PURCHASING-V2 (הבעלים 1.12.2026, docs/specs/purchasing-v2.md, אושר ע״י ה־CTO): כרטיס ספק עם הפריטים שלו, פריטים וספקים חדשים
-- (כרטיס זמני עד שהמשרד פותח אותו בחשבשבת), דרישות רכש מהפקע (חוסר בח״צ / לוח להצמדה, לחיצה בתחנה) שנכנסות לטיוטה לכל ספק,
-- וקבלה בסריקת משטחים. מודול הרכש (src/modules/purchasing).
-- תוספתי בלבד: טבלאות חדשות, ושתי עמודות עם ברירת מחדל ל־purchase_settings. בלי update, בלי drop, בלי מילוי לאחור.
-- Down (ידני): drop table purchase_receipt_pallets, purchase_requisition_links, purchase_requisitions, purchase_supplier_items,
--   purchase_items, purchase_supplier_cards, purchase_temp_counters,
--   board_moves; alter table purchase_settings drop column mount_waste_pct, drop column escalate_hour;
set local lock_timeout = '5s';

-- כרטיס ספק של GOLD FLOW. supplier_key ריק = ספק חדש, "ממתין לפתיחה בחשבשבת" (temp). השם, הח.פ. וטלפון — שלנו; תנאי התשלום לא נקראים בגרסה הזו
create table if not exists purchase_supplier_cards (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  supplier_key text not null default '',
  name text not null,
  tax_id text not null default '',
  partner_id text,
  phone text not null default '',
  contact text not null default '',
  -- איך שולחים לו הזמנה: mail / phone / whatsapp
  send_pref text not null default 'mail' check (send_pref in ('mail', 'phone', 'whatsapp')),
  lead_days integer,
  hash_linked_at timestamptz,
  created_by text,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists purchase_supplier_cards_key_idx on purchase_supplier_cards (plant_id, upper(supplier_key)) where supplier_key <> '';
create index if not exists purchase_supplier_cards_plant_idx on purchase_supplier_cards (plant_id);

-- כרטיס רכש לפריט (מק״ט בחשבשבת, או זמני NEW-0001 עד שנפתח שם). material_key = מפתח החומר של הכללים (rules/board.ts) — כך דרישה מפקע
-- מוצאת את המק״ט ואת הספק המועדף
create table if not exists purchase_items (
  plant_id text not null references plants(id) on delete cascade,
  item_key text not null,
  name text not null,
  family text not null default 'other',
  unit text not null default '',
  pack_qty numeric,
  min_qty numeric,
  -- רק לפריט מלאי (לא לפקעות)
  reorder_point numeric,
  material_key text not null default '',
  spec jsonb,
  temp boolean not null default false,
  hash_linked_at timestamptz,
  -- המק״ט הזמני שהוחלף במק״ט האמיתי
  linked_from text not null default '',
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (plant_id, item_key)
);
create index if not exists purchase_items_material_idx on purchase_items (plant_id, material_key) where material_key <> '';

-- הפריטים של כל ספק: מק״ט אצל הספק, אריזה, מינימום, זמן אספקה, מועדף; המחיר האחרון מההזמנות (source hash = מהקריאה, manual = אדם).
-- ייבוא מחדש מעדכן רק מחיר / תאריך / הזמנה אחרונה, לעולם לא את השדות של אדם
create table if not exists purchase_supplier_items (
  plant_id text not null references plants(id) on delete cascade,
  supplier_key text not null,
  item_key text not null,
  supplier_name text not null default '',
  item_name text not null default '',
  supplier_code text not null default '',
  unit text not null default '',
  pack_qty numeric,
  min_qty numeric,
  lead_days integer,
  preferred boolean not null default false,
  active boolean not null default true,
  last_price numeric,
  last_currency text not null default '',
  last_date date,
  last_number bigint,
  source text not null default 'hash' check (source in ('hash', 'manual')),
  updated_at timestamptz not null default now(),
  primary key (plant_id, supplier_key, item_key)
);
-- ספק מועדף אחד לפריט
create unique index if not exists purchase_supplier_items_pref_idx on purchase_supplier_items (plant_id, item_key) where preferred;

-- דרישת רכש: מהפקע (auto = חוסר שהמערכת מצאה, station = לחיצה בתחנה, job = מכרטיס הפקע), נקודת הזמנה, או ידנית.
-- proposed = ממתינה לאישור ייצור (משימה) → confirmed → drafted (בטיוטה) → ordered (ההזמנה אושרה) → arrived; או cancelled / not_needed / stock
create table if not exists purchase_requisitions (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  source text not null check (source in ('auto', 'station', 'job', 'reorder', 'manual')),
  wo_id text,
  wo_no text not null default '',
  center_id text not null default '',
  material_key text not null,
  family text not null default 'other',
  item_key text not null default '',
  item_name text not null default '',
  spec jsonb,
  qty numeric not null,
  unit text not null default '',
  need_by date,
  state text not null default 'proposed' check (state in ('proposed', 'confirmed', 'drafted', 'ordered', 'arrived', 'cancelled', 'not_needed', 'stock')),
  supplier_key text not null default '',
  supplier_name text not null default '',
  order_id text,
  line_id text,
  note text not null default '',
  reason text not null default '',
  -- בלי תשובה מהייצור עד השעה הזו — עוברת למשרד (purchase_settings.escalate_hour)
  escalate_at timestamptz,
  escalated_at timestamptz,
  confirmed_by text,
  confirmed_by_name text not null default '',
  confirmed_at timestamptz,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- דרישה אחת פתוחה לכל פקע + חומר: הלחיצה בתחנה והחוסר האוטומטי הם אותה שורה
create unique index if not exists purchase_requisitions_open_idx on purchase_requisitions (plant_id, wo_id, material_key)
  where wo_id is not null and state in ('proposed', 'confirmed', 'drafted');
create index if not exists purchase_requisitions_state_idx on purchase_requisitions (plant_id, state);
create index if not exists purchase_requisitions_order_idx on purchase_requisitions (plant_id, order_id) where order_id is not null;

-- שורת טיוטה / הזמנה ← הדרישות שבשבילן היא נפתחה (כמה פקעות על שורה אחת)
create table if not exists purchase_requisition_links (
  plant_id text not null references plants(id) on delete cascade,
  line_id text not null,
  requisition_id text not null references purchase_requisitions(id) on delete cascade,
  qty numeric not null,
  at timestamptz not null default now(),
  primary key (line_id, requisition_id)
);
create index if not exists purchase_requisition_links_req_idx on purchase_requisition_links (plant_id, requisition_id);

-- קבלה בסריקה: משטח / תווית שנסרקו לשורה בקבלה (המימוש באפליקציית המחסן, PR נפרד)
create table if not exists purchase_receipt_pallets (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  receipt_id text not null,
  po_line_id text,
  line_no integer,
  label_code text not null default '',
  lot text not null default '',
  qty numeric not null,
  scanned_by text,
  scanned_by_name text not null default '',
  scanned_at timestamptz not null default now()
);
create unique index if not exists purchase_receipt_pallets_label_idx on purchase_receipt_pallets (plant_id, receipt_id, label_code) where label_code <> '';
create index if not exists purchase_receipt_pallets_receipt_idx on purchase_receipt_pallets (plant_id, receipt_id);

-- מונה למק״טים זמניים (NEW-0001) ולכל דבר זמני אחר, לכל מפעל
create table if not exists purchase_temp_counters (
  plant_id text not null references plants(id) on delete cascade,
  kind text not null,
  last integer not null default 0,
  primary key (plant_id, kind)
);

-- מלאי ח״צ / לוח / קרטון דחוס להצמדה, בגיליונות, כמו paper_moves לנייר (חיובי = נכנס). המלאי = הסכום לפי board_key (rules/board.ts).
-- receipt = קליטה · issue = יצא לפקע בסיום ההצמדה (פעם אחת לפקע) · count = ספירה (ההפרש)
create table if not exists board_moves (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  at timestamptz not null default now(),
  kind text not null check (kind in ('receipt', 'issue', 'count')),
  board_key text not null,
  name text not null default '',
  sheets numeric not null,
  receipt_id text,
  wo_id text,
  note text not null default '',
  by_id text,
  by_name text not null default ''
);
create index if not exists board_moves_key_idx on board_moves (plant_id, board_key);
create unique index if not exists board_moves_issue_idx on board_moves (plant_id, wo_id) where kind = 'issue';

-- פחת ההצמדה (%) מעל הגיליונות המודפסים, והשעה (שעון ישראל) שבה דרישה בלי תשובה מהייצור עוברת למשרד
alter table purchase_settings add column if not exists mount_waste_pct numeric not null default 3;
alter table purchase_settings add column if not exists escalate_hour integer not null default 10;
