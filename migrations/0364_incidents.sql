-- תקלות: צינור אחד לכל האתר (הבעלים 10.12.2026: "תמיד במצב חירום לשלוח דרך וואטסאפ כל תקלה. אני מבקש לוודא שמנגנוני בדיקת התקלות
-- בכל מקום באתר אוספים את המידע והתקלה נלמדת ומטופלת ומדווחת לי מיידית"). רק הוספה: ארבע טבלאות חדשות, בלי לגעת בקיים.
-- Down (ידני): drop table incident_alerts, incidents, cron_heartbeats, incident_settings;
--
-- incidents: תקלה אחת לכל (מפעל, key). plant_scope = plant_id או '' לתקלה של הפלטפורמה כולה (cron שלא רץ, ה־worker של הוואטסאפ).
--   חזרה על אותו key: count עולה ו־last_seen מתעדכן. חזרה אחרי שנפתרה — אותה שורה נפתחת שוב (status open, returns + 1, cycle + 1).
--   message / detail / fix_hint — אחרי ניקוי (src/lib/incidents/rules.ts scrubText): בלי מפתחות, סיסמאות, טלפון, מייל, ת"ז, מחיר, כתובת.
-- incident_alerts: כל התראה שיצאה (או נכשלה), אחת לכל תקלה + מחזור + שלב (open, r30, r120, resolved): המפתח האידמפוטנטי.
--   ה־WhatsApp עצמו הוא שורה ב־meal_wa_jobs עם idem inc:<incident>:<cycle>:<level> (ה־relay מחלק אותן בלי תלות במודול).
-- cron_heartbeats: דופק לכל cron של Vercel (meals-tick, mail-pull, nightly). cron אחר בודק שהדופק לא התיישן.
-- incident_settings: שורה אחת (id 'platform'): המייל של בעל הפלטפורמה לתקלות (ריק = המייל של בעלי מפעל הבית) ומתי רצו הבדיקה היומית
--   והסיכום השבועי. הטלפון לוואטסאפ — מקום אחד בלבד: meal_auto_settings.owner_chat של מפעל הבית (CTO 10.12), לא כאן.
create table if not exists incidents (
  id text primary key,
  plant_id text references plants(id) on delete cascade,
  plant_scope text not null default '',
  area text not null,
  kind text not null,
  severity text not null default 'normal' check (severity in ('low', 'normal', 'high', 'critical')),
  key text not null,
  message text not null default '',
  detail jsonb not null default '{}'::jsonb,
  fix_hint text not null default '',
  status text not null default 'open' check (status in ('open', 'acknowledged', 'resolved')),
  count integer not null default 1,
  cycle integer not null default 1,
  returns integer not null default 0,
  first_seen timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  cycle_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  acknowledged_by text not null default '',
  resolved_at timestamptz,
  resolved_by text not null default '',
  root_cause text not null default '',
  fix_ref text not null default '',
  unique (plant_scope, key)
);
create index if not exists incidents_open on incidents (status, severity, last_seen desc) where status <> 'resolved';
create index if not exists incidents_plant on incidents (plant_scope, last_seen desc);

create table if not exists incident_alerts (
  id text primary key,
  incident_id text not null references incidents(id) on delete cascade,
  cycle integer not null default 1,
  level text not null,
  channel text not null default '' check (channel in ('', 'wa', 'mail', 'wa+mail', 'none')),
  wa_job_id text,
  error text not null default '',
  created_at timestamptz not null default now(),
  unique (incident_id, cycle, level)
);

create table if not exists cron_heartbeats (
  name text primary key,
  last_start_at timestamptz,
  last_ok_at timestamptz,
  last_error text not null default '',
  last_error_at timestamptz
);

create table if not exists incident_settings (
  id text primary key default 'platform' check (id = 'platform'),
  alert_email text not null default '',
  last_selftest_at timestamptz,
  last_weekly_at timestamptz,
  updated_at timestamptz not null default now(),
  updated_by text not null default ''
);

-- every table with plant_id is protected like the others (0360_plant_rls.sql; _test/db/plant-rls.test.ts). incidents.plant_id is
-- nullable: a platform incident (no plant) stays visible
select gf_protect_plant_tables();
