-- למידה לכל לקוח / פורמט הזמנה: איזה מודל AI קורא אותו הכי טוב.
-- פורמט חדש — נקרא בכמה מודלים פעם אחת, כל תוצאה מקבלת ציון (שדות, סכומים, התאמה לטקסט שבקובץ, הסכמה בין המודלים),
-- והמנצח נשמר (best_model). אחר כך — רק הוא. כשההזמנה נשמרת, מה שנשמר הוא האמת: כל תוצאה נבדקת מולו (truth),
-- והמודל הטוב לפורמט מתעדכן לפי הממוצע.
create table if not exists order_formats (
  plant_id text not null references plants(id) on delete cascade,
  format_key text not null,
  label text not null default '',
  best_model text not null default '',
  decided_by text not null default '',
  reads integer not null default 0,
  decided_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (plant_id, format_key)
);

create table if not exists order_model_reads (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  format_key text not null,
  batch_id text not null,
  model text not null,
  output jsonb,
  score numeric not null default 0,
  checks text not null default '',
  ms integer not null default 0,
  chosen boolean not null default false,
  truth numeric,
  order_no text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists order_model_reads_lookup on order_model_reads (plant_id, order_no, created_at desc);
create index if not exists order_model_reads_format on order_model_reads (plant_id, format_key, model);
