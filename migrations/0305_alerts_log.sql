-- התראות מבחוץ לאתר (the owner 25.11 07:25, "להעביר את הניטור לתוך האתר"): כל משלוח של Sentry ל־/api/alerts/sentry נרשם כאן,
-- ומכאן התקציר היומי וההתראה המיידית (src/lib/mes/alerts/sentry.server.ts). רק תוספת: טבלה חדשה ואינדקסים, בלי לגעת בקיים.
-- source: 'sentry' (מקורות אחרים בעתיד). ref: מזהה ה־issue אצל המקור. notified_at: מתי נפתחה עליו התראה מיידית (פעם אחת).
set local lock_timeout = '5s';

create table if not exists alerts_log (
  id text primary key,
  source text not null,
  kind text not null default '',
  action text not null default '',
  ref text not null default '',
  title text not null default '',
  level text not null default '',
  project text not null default '',
  url text not null default '',
  first_seen timestamptz,
  event_count integer not null default 0,
  received_at timestamptz not null default now(),
  notified_at timestamptz
);

create index if not exists alerts_log_ref_idx on alerts_log (source, ref, received_at);
create index if not exists alerts_log_day_idx on alerts_log (source, received_at);
