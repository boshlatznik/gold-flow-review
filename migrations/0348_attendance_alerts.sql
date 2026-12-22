-- Attendance alerts (the owner 9.12.2026 via the CTO, on top of 0342 which is applied and frozen): "ניהול באחריות האדמיניסטרציה ובאחריות בעלים
-- ... כולל מספר כניסות ויציאות ביום אחד, כולל התראה על כניסה כפולה או יציאה כפולה וכו׳", and the automatic WhatsApp alert to the
-- administration group. Module `attendance`. The alerts themselves are not stored: they are derived from the punches every time
-- (src/modules/attendance/rules/alerts.ts), so a correction clears them. Stored here: the plant's settings, the "seen, it is fine"
-- acknowledgements of the sign-only alerts, and which alert went out by WhatsApp (each alert once). Also (the owner 9.12, second message): the
-- log of every worker hours report sent (WhatsApp / e-mail) or printed: who, when, to where (masked).
-- Additive only: new tables. Down (manual): drop table attendance_report_sends, attendance_alert_sends, attendance_alert_acks, attendance_alert_settings;
set local lock_timeout = '5s';

-- no row = the defaults below (WhatsApp off until the owner / administrator turns it on and sets the group)
create table if not exists attendance_alert_settings (
  plant_id text primary key references plants(id) on delete cascade,
  -- in for longer than this (hours): "משמרת ארוכה"; on WhatsApp at once
  long_shift_hours integer not null default 12 check (long_shift_hours between 4 and 24),
  -- the plant's working hours (Israel time, HH:MM); a punch outside them, or on a rest day, is an alert (a sign)
  work_from text not null default '05:00',
  work_to text not null default '22:00',
  -- "לא החתים כניסה עד": a GOLD FLOW worker with no punch by then on a working day
  no_punch_by text not null default '08:00',
  wa_enabled boolean not null default false,
  -- the WhatsApp group chat id (…@g.us)
  wa_target text not null default '',
  -- the morning digest (Israel time): what came up in the quiet hours, and what is still open
  digest_at text not null default '09:30',
  -- each trigger's switch: long_shift, missing_exit, no_punch, double, outside, kiosk_offline (default off)
  triggers jsonb not null default '{"long_shift": true, "missing_exit": true, "no_punch": true, "double": true, "outside": true, "kiosk_offline": false}'::jsonb,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- "אישור": an alert that is only a sign (not from the plant network, outside hours, the kiosk clock, a Lumen worker scanning, a day
-- with no punch) is resolved by a manager with a reason. The others are resolved by correcting the punches
create table if not exists attendance_alert_acks (
  plant_id text not null references plants(id) on delete cascade,
  alert_key text not null,
  reason text not null,
  by_user text not null,
  at timestamptz not null default now(),
  primary key (plant_id, alert_key)
);

-- each alert goes out once: instant (outside the quiet hours), deferred (it came up in the quiet hours → the morning digest), digest
-- (sent in the digest). A row `digest:<date>` marks the day's digest as sent
create table if not exists attendance_alert_sends (
  plant_id text not null references plants(id) on delete cascade,
  alert_key text not null,
  kind text not null check (kind in ('instant', 'deferred', 'digest')),
  wa_job_id text,
  created_at timestamptz not null default now(),
  primary key (plant_id, alert_key)
);

-- every hours report a manager sent to a worker (WhatsApp / e-mail) or printed: who sent it, when, and to where (masked: the last 4
-- digits of the phone, the e-mail with the name hidden). idem: the same report (same days, same numbers) to the same destination goes
-- out once; a failed send may be tried again (status failed → sending)
create table if not exists attendance_report_sends (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null,
  period_from date not null,
  period_to date not null,
  channel text not null check (channel in ('whatsapp', 'email', 'print')),
  dest_masked text not null default '',
  idem text not null,
  status text not null check (status in ('sending', 'sent', 'dry', 'failed', 'printed')),
  error text not null default '',
  attempts integer not null default 1,
  wa_job_id text,
  by_user text not null,
  by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plant_id, idem)
);
create index if not exists attendance_report_sends_worker on attendance_report_sends (plant_id, user_id, created_at desc);
