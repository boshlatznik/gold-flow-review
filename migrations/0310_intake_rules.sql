-- קליטה שלומדת, שלב B (docs/specs/intake-learning-build.md סעיף 4, CTO 26.11.2026): כללים מתיקונים של המשרד.
-- intake_rules: כלל דטרמיניסטי למפעל + לקוח + מפתח פורמט + שדה. נוצר מתיקון אחד במצב trial; שלוש שמירות בלי שינוי → on;
--   תיקון של כלל בניסיון מוריד אותו מיד; כלל מבוסס: החטאה ראשונה מסמנת, שנייה מכבה. proposed — כלל שהמערכת לא יצרה לבד
--   (נכשל בבדיקה לאחור, או הפרש תאריך שנראה פעם אחת). rejected — אדם דחה.
-- intake_rule_events: יומן, מוסיף בלבד, לכל שינוי מצב, פגיעה והחטאה.
-- plants.intake_rules_mode: off (ברירת מחדל) / shadow (לומד ורושם מה היה משתנה, לא נוגע בקריאה) / on. מוסיף בלבד, בלי נתונים: 0 שורות.
alter table plants add column if not exists intake_rules_mode text not null default 'off';

create table if not exists intake_rules (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  customer text not null,
  format_key text not null default '',
  field text not null,
  -- constant / map / source / date-offset
  kind text not null,
  -- map: הערך שנקרא · source: השדה שממנו הערך · אחרת ריק
  pattern text not null default '',
  -- constant / map: הערך שנכנס · date-offset: מספר ימי העבודה · source: ריק
  value text not null default '',
  version integer not null default 1,
  state text not null default 'trial',
  pinned boolean not null default false,
  author text not null default 'system',
  evidence text not null default '{}',
  hits integer not null default 0,
  misses integer not null default 0,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists intake_rules_customer_idx on intake_rules (plant_id, customer, format_key);

create table if not exists intake_rule_events (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  rule_id text not null,
  event text not null,
  detail text not null default '',
  order_code text not null default '',
  by_name text not null default '',
  created_at timestamptz not null default now(),
  -- הסדר של היומן: שני אירועים של אותה שמירה (פגיעה ואז "מבוסס") יכולים לקבל אותה שעה
  seq bigserial
);
create index if not exists intake_rule_events_rule_idx on intake_rule_events (plant_id, rule_id, seq desc);
