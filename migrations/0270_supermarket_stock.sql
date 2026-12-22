set local lock_timeout = '5s';
-- 0270_supermarket_stock.sql — מחסן סופרמרקט (בעלים 22.11.2026: "אני מייצר למלאי ולקוח מושך ממני"). תוספתי בלבד, בלי update ובלי drop.
-- כל ההזמנות נשארות 'mto' (כמו היום): ביום הפריסה שום דבר לא משתנה.

-- 1) סוג אספקה להזמנה (פקע). 'mto' = כמו היום. 'stock' = סופרמרקט
alter table orders add column if not exists supply_mode text not null default 'mto';
alter table orders add column if not exists supply_mode_source text not null default '';   -- intake | manual | suggestion | program | migration
alter table orders add column if not exists supply_mode_by_name text not null default '';
alter table orders add column if not exists supply_mode_at timestamptz;
do $$ begin
  alter table orders add constraint orders_supply_mode_chk check (supply_mode in ('mto','stock'));
exception when duplicate_object then null; end $$;
create index if not exists orders_stock_idx on orders (plant_id, customer, item_code) where supply_mode = 'stock';

-- 2) תכנית מלאי ללקוח+מק"ט (אות חידוש; ברירת מחדל לקליטה)
create table if not exists stock_programs (
  id text primary key,
  plant_id text not null,
  customer text not null,
  customer_id text,
  item_code text not null,
  active boolean not null default true,
  min_qty integer not null default 0,
  target_qty integer not null default 0,
  lead_days integer not null default 14,
  note text not null default '',
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists stock_programs_key on stock_programs (plant_id, customer, item_code);

-- 3) משיכה (call-off): כמות מסוימת שהלקוח מבקש מהסופרמרקט
create table if not exists stock_calloffs (
  id text primary key,
  plant_id text not null,
  customer text not null,
  item_code text not null,
  qty integer not null check (qty > 0),
  need_by date,
  customer_ref text not null default '',
  status text not null default 'open',
  source text not null default 'office',
  delivery_id text references deliveries(id) on delete set null,
  shipped_qty integer not null default 0,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by_name text not null default '',
  cancel_reason text not null default ''
);
do $$ begin
  alter table stock_calloffs add constraint stock_calloffs_status_chk check (status in ('open','noted','shipped','cancelled'));
exception when duplicate_object then null; end $$;
create index if not exists stock_calloffs_open on stock_calloffs (plant_id, status) where status in ('open','noted');

-- שורות המשיכה: מאיזו הזמנה ואילו משטחים (FIFO מהוותיק). wo_ids ריק = עוד לא לוקט
create table if not exists stock_calloff_lines (
  id text primary key,
  calloff_id text not null references stock_calloffs(id) on delete cascade,
  plant_id text not null,
  order_id text not null references orders(id),
  qty integer not null check (qty > 0),
  wo_ids jsonb not null default '[]'::jsonb
);
create index if not exists stock_calloff_lines_order on stock_calloff_lines (order_id);

-- 4) הצעות סיווג אוטומטיות — רק הצעה; אדם מאשר
create table if not exists stock_mode_suggestions (
  id text primary key,
  plant_id text not null,
  order_id text not null references orders(id),
  score integer not null,
  reasons jsonb not null default '[]'::jsonb,
  status text not null default 'pending',
  decided_by_name text not null default '',
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index if not exists stock_mode_suggestions_pending on stock_mode_suggestions (order_id) where status = 'pending';

-- 5) מיקום משטח מוגמר במחסן (טקסט חופשי עכשיו)
alter table work_orders add column if not exists fg_location text not null default '';
