-- Site login from the attendance clock (the owner 14.12.2026, the plan he approved: "פקודה אחת שאומרת שהעובד חופשי להתחבר - יש לו הרשאה,
-- ופקודה שנייה שמבטלת את ההרשאה שלו לחיבור"). Additive only: new nullable columns and two new tables.
--
-- members.login_allowed: the one flag the two commands set. An entry punch sets it true, an exit punch sets it false; a manager can set
--   it by hand with a reason (the clock is broken, a forgotten exit). null = never set.
-- members.login_changed_at: when it last changed. A session signed in before a revoke is asked "להישאר מחובר?"; one opened after it (the
--   phone's clock-QR sign-in on the way to the entry press) is "not clocked in yet".
-- members.clock_exempt: "פטור מהחתמת שעון" (only the owner sets it). An owner, a supplier's user and a trial buyer never need it.
-- attendance_settings.login_needs_punch: the plant's switch "כניסה לאתר רק עם הרשאה מהשעון". null / false = off (GOLD FLOW is installed at
--   customers; nothing changes until the plant turns it on).
alter table members add column if not exists login_allowed boolean;
alter table members add column if not exists login_changed_at timestamptz;
alter table members add column if not exists clock_exempt boolean;
alter table attendance_settings add column if not exists login_needs_punch boolean;

-- every grant / revoke and every exempt change: who, when, why (never updated, never deleted)
create table if not exists login_permission_log (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  -- 'grant' | 'revoke' | 'exempt' | 'not_exempt' | 'switch_on' | 'switch_off'
  action text not null,
  -- 'punch' (the clock) | 'manager' (by hand)
  source text not null,
  by_user text not null default '',
  by_name text not null default '',
  reason text not null default '',
  at timestamptz not null default now()
);
create index if not exists login_permission_log_user on login_permission_log (plant_id, user_id, at);

-- "להישאר מחובר בשם <שם>": a computer still signed in as a worker who clocked out, answered "stay". It stays signed in until it signs
-- out; a later revoke (a newer login_changed_at) asks again. session_id = Better Auth's session.id, never its token.
create table if not exists login_kept_sessions (
  session_id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  kept_at timestamptz not null default now(),
  ip text not null default ''
);
create index if not exists login_kept_sessions_user on login_kept_sessions (user_id);

-- the two new plant tables get row-level security like every plant table (0360_plant_rls.sql)
select gf_protect_plant_tables();
