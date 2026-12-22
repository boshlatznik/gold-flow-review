-- דוגמאות ללמידה של מסנן ההזמנות (xAI) בתיבת ה־Gmail:
--   negative — מייל שהמנהל דחה במסך האישור (לא הזמנה)
--   positive — מייל שסונן כ"לא הזמנה" אבל המנהל פתח ממנו הזמנה ידנית (פספוס)
-- נשמר רק מה שעוזר לזהות בפעם הבאה: השולח, הנושא וצורת הקבצים. לא תוכן ההודעה.
create table if not exists mail_examples (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null check (kind in ('positive', 'negative')),
  message_id text not null default '',
  sender text not null default '',
  subject text not null default '',
  file_shape text not null default '',
  note text not null default '',
  created_at timestamptz not null default now(),
  unique (plant_id, message_id, kind)
);
create index if not exists mail_examples_plant_idx on mail_examples (plant_id, created_at desc);
