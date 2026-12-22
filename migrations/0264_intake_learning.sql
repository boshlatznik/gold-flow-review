-- לולאת הלמידה של קליטת ההזמנות (docs/intake-learning-loop.md, 22.11.2026): מה שהקורא נתן להצעה מהמייל מול ההזמנה שנפתחה בפועל
-- בלי המסך של ההצעה — אדם פתח אותה ביד, ואז סגר את ההצעה ככפילות ("כבר נפתחה"), או שהמערכת סגרה אותה לבד.
-- order_field_audit (0256) מכסה רק הזמנה שנשמרה מתוך המסמך; כאן ההשוואה היא מול ההזמנה הקיימת. שורה לכל שדה, כמו שם.
-- מתג לכל מפעל, כבוי כברירת מחדל, בעלים בלבד. רק מתעד: שום החלטה בקליטה לא תלויה בו. מוסיף בלבד.
alter table plants add column if not exists intake_learning_capture boolean not null default false;

create table if not exists intake_learning (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  proposal_id text not null,
  -- manual-match: אדם סגר ככפילות · auto-match: המערכת סגרה (כפילות ודאית)
  how text not null,
  format_key text not null default '',
  customer text not null default '',
  reader text not null default '',
  template text not null default '',
  confidence real,
  order_code text not null default '',
  order_no text not null default '',
  line_no integer not null default 0,
  field text not null,
  outcome text not null,
  read_value text not null default '',
  saved_value text not null default '',
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  unique (plant_id, proposal_id, line_no, field)
);
create index if not exists intake_learning_plant_idx on intake_learning (plant_id, created_at desc);
create index if not exists intake_learning_format_idx on intake_learning (plant_id, format_key);
