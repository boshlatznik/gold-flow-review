-- מודול הרכש, חלק 2 (בעלים 16.11.2026: "תתקדם כמובן תבנה את ההמשך"): הזמנת רכש ב־GOLD FLOW — טיוטה מבקשות, אישור, נעילה.
-- עדיין בלי השפעה החוצה: לא נכתב לחשבשבת ולא יוצא לספק (חלקים 3 ו־4). src/modules/purchasing.
--
-- status: draft = טיוטה · approved = אושרה (המספר והתאריך ננעלו) · cancelled = בוטלה
-- number: המספר שלנו, נקבע באישור הראשון ונשאר גם אחרי שינוי ואישור מחדש. שנה + 2 + מונה: 26200001 (מוצג 26/R00001),
--         כמו שהבעלים אישר טווח משלנו (3.11). חשבשבת שומרת את המספר שלנו על מסמך אמיתי (הוכח 15.11 על 26900021).
create table if not exists purchase_orders (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  number bigint,
  status text not null default 'draft' check (status in ('draft', 'approved', 'cancelled')),
  supplier_key text not null default '',
  supplier_name text not null default '',
  doc_date date,
  due_date date,
  -- לספק (מודפס בהזמנה) / פנימי
  note text not null default '',
  internal_note text not null default '',
  created_by text,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  approved_by text,
  approved_by_name text not null default '',
  approved_at timestamptz,
  -- כל שמירה אחרי אישור מחזירה לטיוטה ומעלה גרסה: אישור מחדש
  version integer not null default 1
);
create unique index if not exists purchase_orders_number_idx on purchase_orders (plant_id, number) where number is not null;
create index if not exists purchase_orders_status_idx on purchase_orders (plant_id, status, created_at desc);

-- שורות: מק"ט, כמות, מחיר ומטבע לשורה (הכותרת בשקלים), והרכש האחרון להשוואה
create table if not exists purchase_lines (
  id text primary key,
  order_id text not null references purchase_orders(id) on delete cascade,
  plant_id text not null references plants(id) on delete cascade,
  line_no integer not null,
  item_key text not null default '',
  item_name text not null default '',
  details text not null default '',
  qty numeric not null,
  unit text not null default '',
  price numeric not null default 0,
  currency text not null default 'ש"ח',
  due_date date,
  request_id text,
  -- מספר פקע מוקפא (שדה בקובץ לחשבשבת: עד 20 תווים)
  job_no text not null default '',
  last_price numeric,
  last_currency text,
  last_number bigint,
  last_date date
);
create index if not exists purchase_lines_order_idx on purchase_lines (order_id, line_no);
create index if not exists purchase_lines_item_idx on purchase_lines (plant_id, upper(item_key));

-- המונה לשנה (נעול בשורה: שני אישורים באותו רגע לא מקבלים אותו מספר)
create table if not exists purchase_counters (
  plant_id text not null references plants(id) on delete cascade,
  year integer not null,
  last bigint not null default 0,
  primary key (plant_id, year)
);

-- יומן ההזמנה: לא נערך ולא נמחק
create table if not exists purchase_order_events (
  id bigserial primary key,
  plant_id text not null references plants(id) on delete cascade,
  order_id text not null,
  at timestamptz not null default now(),
  by_id text,
  by_name text not null default '',
  action text not null,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists purchase_order_events_idx on purchase_order_events (plant_id, order_id, at);

create or replace function purchase_append_only() returns trigger language plpgsql as $$
begin
  raise exception '%: append only', tg_table_name;
end $$;

drop trigger if exists purchase_order_events_no_change on purchase_order_events;
create trigger purchase_order_events_no_change before update or delete on purchase_order_events
  for each row execute function purchase_append_only();

-- הבקשה בתוך טיוטה / הזמנה של GOLD FLOW (עד שההזמנה נקראת בחזרה מחשבשבת, חלק 3)
alter table material_requests add column if not exists gf_order_id text;
create index if not exists material_requests_gf_order_idx on material_requests (plant_id, gf_order_id) where gf_order_id is not null;
