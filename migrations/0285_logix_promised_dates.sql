-- LOGIX שלב 2 (תוכנית "מודל הנתונים: תאריכים נפרדים", החלטת בעלים 9): תאריך מבוקש ותאריך מובטח לכל הזמנה וחלק.
-- הסוכן מבקש; הבוט רושם הצעה (logix_proposals); אדם מאשר כמובטח. שורה אחת לכל (מפעל, הזמנה, חלק): המצב הנוכחי.
-- ההיסטוריה ביומן (delivery_actions before/after, 0288). תוספת בלבד; המסכים מאחורי המודול logix_ops (כבוי כברירת מחדל).
create table if not exists promised_dates (
  plant_id text not null references plants(id) on delete cascade,
  order_id text not null references orders(id) on delete cascade,
  part integer not null default 1,
  requested date,
  proposed date,
  promised date,
  set_by text not null default '',
  set_by_name text not null default '',
  set_at timestamptz not null default now(),
  source text not null default 'office' check (source in ('agent', 'bot', 'office')),
  status text not null default 'proposed' check (status in ('proposed', 'promised', 'rejected')),
  primary key (plant_id, order_id, part)
);
create index if not exists promised_dates_promised_idx on promised_dates (plant_id, promised) where status = 'promised';
