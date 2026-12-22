-- יומן המקור של כל שדה בהזמנה שנפתחה ממסמך (תוכנית קליטת ההזמנות P3, 18.11.2026).
-- order_read_snapshots: מה שהקורא נתן לקובץ שנגרר למסך פתיחת ההזמנה. המסך מחזיק רק את המזהה (כמו מזהה ההצעה מהמייל),
--   והשמירה משווה מולו. נמחק אחרי 90 יום. הזמנה מהמייל לא נשמרת כאן: מה שנקרא שמור בהצעה (mail_proposals.payload).
-- order_field_audit: שורה לכל שדה בכל הזמנה שנשמרה ממסמך — הקורא צדק (same), אדם תיקן (changed, עם שני הערכים),
--   אדם מילא (filled), או נשאר ריק (empty). בלי עמודת לקוח: הלקוח נלקח מההזמנה עצמה (order_code), כך שמיזוג לקוחות לא משאיר שם ישן.
create table if not exists order_read_snapshots (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null default '',
  file_name text not null default '',
  read jsonb not null,
  created_at timestamptz not null default now()
);
create index if not exists order_read_snapshots_plant_idx on order_read_snapshots (plant_id, created_at);

create table if not exists order_field_audit (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  order_code text not null,
  order_no text not null default '',
  origin text not null default '',
  reader text not null default '',
  template text not null default '',
  confidence real,
  line_no integer not null default 0,
  field text not null,
  outcome text not null,
  read_value text not null default '',
  saved_value text not null default '',
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists order_field_audit_plant_idx on order_field_audit (plant_id, created_at desc);
create index if not exists order_field_audit_order_idx on order_field_audit (plant_id, order_code);
