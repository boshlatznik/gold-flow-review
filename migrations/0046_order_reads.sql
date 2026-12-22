-- קליטת הזמנה מקובץ בזרימה: עבודת קריאה שרצה ברקע וכותבת כל פרט שזוהה (pulled), כדי שהמסך יתמלא תוך כדי.
-- stop: המשתמש לחץ "עצור" — הקריאה נעצרת, ומה שכבר נכתב נשאר.
-- status: running / done / stopped / idle (אין התקדמות) / failed. הקובץ עצמו לא נשמר כאן.

create table if not exists order_reads (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  created_by text not null,
  status text not null default 'running',
  stage text not null default '',
  pulled text not null default '',
  extra text not null default '{}',
  error text not null default '',
  stop boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists order_reads_plant_idx on order_reads (plant_id, created_at desc);
