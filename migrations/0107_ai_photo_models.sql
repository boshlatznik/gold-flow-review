-- המודל לזיהוי קופסה מתמונה (בעלים, 20.10.2026: "תבדוק מי הכי כשיר למשימה, הכי מהיר ומדויק, ואיתו תעבוד. פעם בחודש
-- תעשה בדיקה ואם יש מישהו טוב יותר תחליף"). תמונות בדיקה עם התשובה הנכונה, הרצות השוואה, והמודל שנבחר.

-- תמונת בדיקה: סגנון צפוי (מזהה סגנון של המחולל, או none = קופסה שאינה אחד הסגנונות) ומידות צפויות (לא חובה)
create table if not exists ai_photo_refs (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  image text not null,
  media_type text not null default 'image/jpeg',
  expect_style text not null,
  expect_l numeric,
  expect_w numeric,
  expect_d numeric,
  note text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists ai_photo_refs_plant on ai_photo_refs (plant_id, created_at);

-- הרצת השוואה: כל מודל רץ בנפרד (בתוך זמן הפונקציה); results — תוצאה לכל מודל; כשכל המודלים רצו — ההחלטה
create table if not exists ai_photo_runs (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  run_at timestamptz not null default now(),
  trigger text not null,
  models jsonb not null,
  results jsonb not null default '{}'::jsonb,
  finished_at timestamptz,
  best_model text not null default '',
  chosen_model text not null default '',
  switched boolean not null default false,
  note text not null default ''
);
create index if not exists ai_photo_runs_plant on ai_photo_runs (plant_id, run_at desc);

-- המודל שהאתר עובד איתו לתמונות: auto (מההשוואה) או manual (בחירת הבעלים — ההשוואה החודשית רק ממליצה)
create table if not exists ai_photo_model (
  plant_id text primary key references plants(id) on delete cascade,
  model text not null,
  how text not null,
  chosen_at timestamptz not null default now(),
  run_id text
);
