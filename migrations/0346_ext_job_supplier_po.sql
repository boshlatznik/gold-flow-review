-- עבודה אצל ספקים — הזמנת עבודה לספק לכל פקע (הבעלים 9.12.2026: "רכש יהיה אוטומטי בבחירת ספק ייצא עם הוראות התחנה של הספק.
-- אם מספר תחנות הן לאותו ספק הרכש ייצא אחד לכל התחנות"). מודול ext_po (src/modules/ext_po). רק הוספה: שלוש טבלאות חדשות.
-- ההזמנה עצמה היא הזמנת רכש רגילה (purchase_orders / purchase_lines, auto = 'ext-job'): אותו מספור, אותו PDF ואותו מסלול מייל.
--
-- ext_stage_suppliers: הספק הקבוע של שלב "אצל ספק" במפעל (אשף ההקמה, ניהול ← שלבים). partner_id = partners.id.
create table if not exists ext_stage_suppliers (
  plant_id text not null references plants(id) on delete cascade,
  center_id text not null,
  partner_id text not null,
  updated_by_name text not null default '',
  updated_at timestamptz not null default now(),
  primary key (plant_id, center_id)
);

-- ext_job_suppliers: בחירה לפקע אחת (מסך השחרור / כרטיס הפקע). partner_id '' = השלב נעשה במפעל בפקע הזו.
create table if not exists ext_job_suppliers (
  plant_id text not null references plants(id) on delete cascade,
  wo_id text not null,
  center_id text not null,
  partner_id text not null default '',
  updated_by_name text not null default '',
  updated_at timestamptz not null default now(),
  primary key (plant_id, wo_id, center_id)
);

-- ext_job_orders: הזמנת עבודה אחת לכל פקע וספק. order_id = purchase_orders.id.
-- approved_lines: השורות כפי שאושרו (מספרים נעולים). revisions: הערות "שינוי בהזמנה" אחרי אישור — [{at, text, hash}].
create table if not exists ext_job_orders (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  wo_id text not null,
  partner_id text not null,
  order_id text not null references purchase_orders(id) on delete cascade,
  status text not null default 'draft' check (status in ('draft', 'approved', 'cancelled')),
  -- השורות כפי שנכתבו לאחרונה בהזמנה (להשוואה בסנכרון הבא)
  lines jsonb not null default '[]'::jsonb,
  approved_lines jsonb,
  -- נשלחה לפורטל הספק (משתמשי הספק רואים אותה)
  portal_at timestamptz,
  revisions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists ext_job_orders_open_idx on ext_job_orders (plant_id, wo_id, partner_id) where status <> 'cancelled';
create index if not exists ext_job_orders_order_idx on ext_job_orders (order_id);

-- הגדרות המפעל: שם הלקוח בהזמנה לספק (ברירת מחדל: לא), ומתג השליחה במייל (הבעלים; כבוי = לא יוצא מייל לספק)
create table if not exists ext_po_settings (
  plant_id text primary key references plants(id) on delete cascade,
  show_customer boolean not null default false,
  mail_on boolean not null default false,
  updated_at timestamptz not null default now()
);
