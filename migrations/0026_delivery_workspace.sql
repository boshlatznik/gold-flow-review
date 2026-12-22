-- תעודות משלוח: מסך עבודה מלא (חיפוש, ביטול עם החזרת מלאי, מעקב).
--
-- 1. ביטול אינו מחיקה: סטטוס 'cancelled' + מי, מתי, ולמה.
-- 2. מי הפיק / הנפיק / סימן נשלחה, והערת פנים (לא מודפסת ללקוח).
-- 3. delivery_stock_moves: יומן תנועות המלאי של התעודות. עד עכשיו "נלקח מהמחסן" חושב מסכום שורות התעודות.
--    מעכשיו כל שורה כותבת תנועת 'issue' (כמות חיובית) מהפקע/הזמנה שלה, וביטול כותב לכל תנועה כזו
--    תנועת 'return' הפוכה שמצביעה עליה (reverses_id). הזמינות במחסן = מוכן פחות סכום התנועות.
--    unique על reverses_id: אי אפשר להחזיר אותה תנועה פעמיים, גם בשתי לחיצות במקביל.
-- 4. delivery_events: לוג פעולות על התעודה (מי, מתי, מה).

alter table deliveries add column if not exists created_by text not null default '';
alter table deliveries add column if not exists created_by_name text not null default '';
alter table deliveries add column if not exists issued_by_name text not null default '';
alter table deliveries add column if not exists shipped_by_name text not null default '';
alter table deliveries add column if not exists cancelled_at timestamptz;
alter table deliveries add column if not exists cancelled_by_name text not null default '';
alter table deliveries add column if not exists cancel_reason text not null default '';
alter table deliveries add column if not exists internal_note text not null default '';

create index if not exists deliveries_status_idx on deliveries (plant_id, status, created_at desc);

create table if not exists delivery_stock_moves (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  delivery_id text not null references deliveries(id) on delete cascade,
  line_id text not null references delivery_lines(id) on delete cascade,
  order_id text not null references orders(id),
  job_no text not null default '',
  item_code text not null default '',
  qty integer not null,
  kind text not null check (kind in ('issue', 'return')),
  reverses_id text references delivery_stock_moves(id),
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);

create unique index if not exists delivery_stock_moves_reverse_once on delivery_stock_moves (reverses_id) where reverses_id is not null;
create index if not exists delivery_stock_moves_order_idx on delivery_stock_moves (order_id);
create index if not exists delivery_stock_moves_doc_idx on delivery_stock_moves (delivery_id);

-- תעודות קיימות: תנועת ניפוק לכל שורה, כדי שהזמינות תישאר בדיוק כמו קודם
insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind, created_at)
select 'mv-' || l.id, d.plant_id, d.id, l.id, l.order_id, l.job_no, l.item_code, l.qty, 'issue', d.created_at
from delivery_lines l
join deliveries d on d.id = l.delivery_id
where not exists (select 1 from delivery_stock_moves m where m.line_id = l.id);

create table if not exists delivery_events (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  delivery_id text not null references deliveries(id) on delete cascade,
  action text not null,
  detail text not null default '',
  user_name text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists delivery_events_doc_idx on delivery_events (delivery_id, created_at);

-- היסטוריה לתעודות קיימות מהשדות שכבר נשמרו
insert into delivery_events (id, plant_id, delivery_id, action, detail, created_at)
select 'ev-c-' || d.id, d.plant_id, d.id, 'create', 'התעודה נוצרה', d.created_at from deliveries d
where not exists (select 1 from delivery_events e where e.delivery_id = d.id);
insert into delivery_events (id, plant_id, delivery_id, action, detail, created_at)
select 'ev-i-' || d.id, d.plant_id, d.id, 'issue', 'הונפקה · קובץ חשבשבת נבנה', d.issued_at from deliveries d
where d.issued_at is not null and not exists (select 1 from delivery_events e where e.id = 'ev-i-' || d.id);
insert into delivery_events (id, plant_id, delivery_id, action, detail, created_at)
select 'ev-s-' || d.id, d.plant_id, d.id, 'ship', 'סומנה כנשלחה · תעודה חתומה נקלטה', d.shipped_at from deliveries d
where d.shipped_at is not null and not exists (select 1 from delivery_events e where e.id = 'ev-s-' || d.id);
