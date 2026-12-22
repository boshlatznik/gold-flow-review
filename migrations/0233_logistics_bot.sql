-- מודול המשלוחים + בוט לוגיסטיקה (בעלים 17.11: "Driver App Bot" — סוכן חיצוני שמנהל את סידור המשלוחים; התוכנית ב־audit/driver-bot-plan.md).
-- שלב 1: זהות, קריאה, יומן פעולות ותיבת דוחות. מפתח אחד למפעל, נוצר בניהול → משאית; נשמר רק ה־sha256, מוצג פעם אחת.
create table if not exists logistics_bot (
  plant_id text primary key references plants(id) on delete cascade,
  key_hash text not null default '',
  key_at timestamptz,
  seen_at timestamptz,
  -- הרשאות (שלב 1: read, feedback). לעולם לא: מחירים, הנפקה וביטול תעודות, חתימות, סימון "נמסרה" בלי חתימה, משתמשים, מחיקה
  scopes jsonb not null default '["read","feedback"]'::jsonb,
  created_by_name text not null default ''
);

-- יומן הפעולות של מודול המשלוחים (בעלים 17.11: "same permissions and audit log, with actor = human user or 'בוט לוגיסטיקה'").
-- כל שינוי בסידור — מהמסך או מהבוט — נרשם כאן, עם מי עשה. הבוט רושם גם קריאות; מזה גם מגבלת הקצב שלו (60 בדקה)
create table if not exists delivery_actions (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  at timestamptz not null default now(),
  actor_kind text not null default 'user',
  actor_id text not null default '',
  actor_name text not null default '',
  action text not null,
  method text not null default 'GET',
  input jsonb not null default '{}'::jsonb,
  ok boolean not null default true,
  status integer not null default 200,
  error text not null default '',
  ids jsonb not null default '[]'::jsonb
);
create index if not exists delivery_actions_plant_at_idx on delivery_actions (plant_id, at desc);

-- דוח יומי ו"חוות דעת לשיפור" מהבוט. המשימה הלילית (23:15) קוראת את מה שעוד לא נקרא, כותבת הכרעה ופותחת משימה לבעלים
create table if not exists bot_feedback (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null,
  text text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  verdict text not null default '',
  task_id text
);
create index if not exists bot_feedback_plant_idx on bot_feedback (plant_id, created_at desc);

-- טלפון של סוכן מכירות (הבוט מעדכן את הסוכן לאן נוסעים היום). עד שממולא — מופיע ברשימת החוסרים
alter table members add column if not exists phone text not null default '';
