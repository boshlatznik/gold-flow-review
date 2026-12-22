-- בוט קריאת מחסן המבלטים: מפתח אחד למפעל, מוצג פעם אחת, נשמר רק ה-sha256 (כמו intake_bot / logistics_bot).
-- היקף ברירת מחדל dies:read בלבד. בלי כתיבה. מפתח נפרד מבוט הלוגיסטיקה (gfd_ ולא gfl_): מפתח של בוט אחד לא פותח את השני.
create table if not exists dies_bot (
  plant_id text primary key references plants(id) on delete cascade,
  key_hash text not null default '',
  key_at timestamptz,
  seen_at timestamptz,
  revoked_at timestamptz,
  scopes jsonb not null default '["dies:read"]'::jsonb,
  created_by_name text not null default '',
  -- מגבלת קצב (60 בדקה): חלון נוכחי ומספר הפניות בו. אין יומן פעולות של המשלוחים כאן, ולכן המונה על השורה עצמה
  rate_at timestamptz,
  rate_n integer not null default 0
);
