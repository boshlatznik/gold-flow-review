-- כללי סינון לדואר שאינו הזמנה, כנתונים (תוכנית קליטת ההזמנות T3, בעלים 22.11.2026): כללים שמנהל מוסיף, עורך ומכבה,
-- לצד הכללים הקבועים שבקוד (mail/pre-rules.ts). כלל שתפס מייל סוגר אותו לפני ה־AI, והמייל נרשם בקטלוג הדואר עם הקטגוריה —
-- לא נכנס לתור האישורים. כלל שתפס מייל שהתברר כהזמנה ("זו הזמנה, פספסת") מסומן, ואחרי פעמיים נכבה לבד. מוסיף בלבד.
--
-- signal: subject (הנושא) · file (שמות הקבצים: תופס רק כשכל המסמכים המצורפים מתאימים) · sender (כתובת השולח) · body (מה שנכתב במייל).
-- match: contains (מכיל) · starts (מתחיל ב) · glob (* כל רצף, ? תו אחד, # ספרה). אין ביטוי רגולרי חופשי.
-- seed_key: כלל שהמערכת הוסיפה בעצמה (פעם אחת לכל מפעל). no: המספר של הכלל במפעל, כמו שהוא מופיע בסיבה של המייל.
create table if not exists mail_rules (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  no integer not null,
  category text not null,
  signal text not null,
  match text not null default 'contains',
  pattern text not null,
  note text not null default '',
  enabled boolean not null default true,
  version integer not null default 1,
  hits integer not null default 0,
  last_hit_at timestamptz,
  misses integer not null default 0,
  flagged boolean not null default false,
  flag_note text not null default '',
  seed_key text not null default '',
  created_by_name text not null default '',
  updated_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plant_id, no)
);
create unique index if not exists mail_rules_seed_idx on mail_rules (plant_id, seed_key) where seed_key <> '';

-- כל גרסה של כלל, כמו שהייתה: מי שינה, מתי ומה
create table if not exists mail_rule_versions (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  rule_id text not null references mail_rules(id) on delete cascade,
  version integer not null,
  snapshot jsonb not null,
  by_name text not null default '',
  at timestamptz not null default now()
);
create index if not exists mail_rule_versions_rule_idx on mail_rule_versions (rule_id, version desc);
