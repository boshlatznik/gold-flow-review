-- מודול הרכש, חלק 7 — מחיר לקבלן משנה לפי מוצר (בעלים 17.11.2026: "באישור כל עבודה נמלא את המחירון בשלבים - חלק קיים בחשבשבת -
-- המערכת צריכה להציע משם לפי רכש אחרון (מנגנון זה קיים כבר בזיהוי)").
-- ההזמנות לג.ר בחשבשבת הן לפי המוצר עצמו (מק"ט 52247 מגש אירוח...), לכן המחיר נלמד לכל מוצר: באישור טיוטה של קבלן משנה
-- כל שורה נשמרת כאן, והעבודה הבאה של אותו מוצר אצל אותו ספק באותו שלב מקבלת אותו מחיר.
create table if not exists purchase_subcontract_items (
  plant_id text not null references plants(id) on delete cascade,
  partner_id text not null,
  center_id text not null,
  item_key text not null,
  item_name text not null default '',
  supplier_key text not null default '',
  supplier_name text not null default '',
  unit text not null default '',
  price numeric not null default 0,
  currency text not null default 'ש"ח',
  order_number bigint,
  updated_by_name text not null default '',
  updated_at timestamptz not null default now(),
  primary key (plant_id, partner_id, center_id, item_key)
);

-- הקשר מהשורה בטיוטה לספק ולשלב — כדי ללמוד באישור גם אחרי שהמשרד ערך את השורות
alter table purchase_subcontract_jobs add column if not exists partner_id text not null default '';
alter table purchase_subcontract_jobs add column if not exists center_id text not null default '';
alter table purchase_subcontract_jobs add column if not exists wo_no text not null default '';
