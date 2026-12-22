-- מפעלי ניסיון (Trial plants): קונה מבחוץ פותח מפעל משלו (plant_id חדש, לא אות הזהב), רואה מספר על אריזה או פקע על מסמך
-- על המכונות שלו, ומשאיר ליד. למפעל ניסיון אין מייל, מדפסת או מערכת ישנה. 8 קריאות, ואחרי 30 יום — קריאה בלבד.
-- מספור 0108: הענף gold-nest-sync מוסיף 0107.

create table if not exists trial_plants (
  plant_id text primary key references plants(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  contact_name text not null,
  email text not null,
  country text not null,
  lang text not null default 'en',
  -- התיבה בדלת: "זו הדגמה — המספרים של מפעל לדוגמה, לא המחירים שלי"
  demo_ack boolean not null default false,
  -- המכונות: [{ id, name, sheet: 'half' | 'full', on }] — הגיליון בס״מ לפי rules/trial.ts (50×70 / 70×100)
  machines text not null default '[]',
  -- קריאות (צילום אריזה / מסמך הזמנה) שנוצלו מתוך reading_limit — קריאה, לא פקע
  readings integer not null default 0,
  reading_limit integer not null default 8,
  -- גיבוב של כתובת ה־IP (לא הכתובת עצמה) — הגבלת פתיחות ממקום אחד
  ip_hash text not null default '',
  created_at timestamptz not null default now(),
  locks_at timestamptz not null default (now() + interval '30 days')
);

create index if not exists trial_plants_created_idx on trial_plants (created_at);
create index if not exists trial_plants_ip_idx on trial_plants (ip_hash, created_at);

-- כל קריאה של מפעל ניסיון: מה הועלה, אם נקרא, ומה זוהה (לפתיחת הדוגמה ולשאלה "הקובץ שלו")
create table if not exists trial_files (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null check (kind in ('pack', 'order')),
  name text not null default '',
  mime text not null default '',
  -- null = בקריאה; true = זוהה משהו; false = הקריאה נכשלה (הדוגמה נפתחת בכל זאת)
  ok boolean,
  summary text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists trial_files_plant_idx on trial_files (plant_id, created_at);
create index if not exists trial_files_day_idx on trial_files (created_at);

-- מה הקונה עשה: הצעה שנשמרה (אחרי שינוי?) או הזמנה שאושרה — מהקובץ שלו או מהדוגמה. מכאן "ליד חם"
create table if not exists trial_events (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null check (kind in ('quote', 'order')),
  file_id text not null default '',
  own_file boolean not null default false,
  changed boolean not null default false,
  -- מספר ההצעה / קוד ההזמנה, והמכונה (שם · גיליון) שעליה נעשה
  ref text not null default '',
  machine text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists trial_events_plant_idx on trial_events (plant_id, created_at);
