-- LOGIX שלב 2: פיד חריגים עם אישור קריאה (ack). נוצר במעבר קריאה בלבד על הנתונים הקיימים (logix-ops.server.ts scanExceptions):
-- מובטח שעבר ולא נמסר, משובץ ולא מוכן, תעודה ביותר מיום אחד, משאית מעל הקיבולת. חריג אחד פתוח לכל (מפעל, סוג, נושא);
-- resolved_at כשהמצב כבר לא קיים. תוספת בלבד.
create table if not exists logix_exceptions (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null,
  subject text not null,
  severity text not null default 'warn' check (severity in ('info', 'warn', 'high')),
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  seen_at timestamptz not null default now(),
  resolved_at timestamptz,
  ack_at timestamptz,
  ack_by text,
  ack_by_name text not null default ''
);
create unique index if not exists logix_exceptions_subject_idx on logix_exceptions (plant_id, kind, subject);
create index if not exists logix_exceptions_open_idx on logix_exceptions (plant_id, created_at desc) where resolved_at is null;
