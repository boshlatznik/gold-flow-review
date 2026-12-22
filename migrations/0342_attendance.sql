-- Attendance, stage 1 (the owner 8.12.2026; docs/gold-app/plan-v3.md §10, the first step of that plan). Module `attendance`
-- (src/modules/attendance), off by default: no row in plant_modules = off.
-- GOLD FLOW collects punches and exports them to Adkanit 2000 (adclock.dat). Lumen (the physical clock) keeps running: each worker has a
-- punch source, and only GOLD FLOW workers punch here and are exported — never both for one worker.
-- The phone proves who (the signed-in session), the device proves where: the entrance computer (Windows XP, offline) shows a rotating code
-- (TOTP-SHA256 of a per-device secret, 15 s steps). IP and plant Wi-Fi are signs only, never a block.
-- The phone also proves who with its own biometric / screen lock (WebAuthn passkeys, CTO 8.12): only the credential id and its PUBLIC key
-- are stored — never a face image or a biometric template.
-- Additive only: new tables and nullable / defaulted columns on members. Down (manual): drop table attendance_challenges,
-- attendance_enroll_links, attendance_passkeys, attendance_settings, attendance_export_items, attendance_exports, attendance_fixes,
-- attendance_attempts, attendance_events, attendance_devices; alter table members drop column adkanit_emp_no, drop column adkanit_card_no,
-- drop column punch_source;
set local lock_timeout = '5s';

-- per worker: the employee number in Adkanit (EmpNum, unique in the plant), the card the worker holds now (CardNum: positions 3–9 of
-- adclock.dat; cards are recycled over the years, so it is unique only among the plant's current members) and where they punch
alter table members add column if not exists adkanit_emp_no integer check (adkanit_emp_no between 1 and 9999999);
alter table members add column if not exists adkanit_card_no integer check (adkanit_card_no between 1 and 9999999);
alter table members add column if not exists punch_source text not null default 'lumen' check (punch_source in ('lumen', 'goldflow'));
create unique index if not exists members_adkanit_emp_no on members (plant_id, adkanit_emp_no) where adkanit_emp_no is not null;
create unique index if not exists members_adkanit_card_no on members (plant_id, adkanit_card_no) where adkanit_card_no is not null;

-- plan §10 "devices": the entrance display. kind 'entrance_xp' = the static page on the XP computer. The secret is sealed (AES-256-GCM,
-- key derived from the site secret, as the mailbox password) because the server must recompute the code; it never returns to a screen
-- except inside the downloaded kiosk.txt / kiosk.html. Regenerating = revoke this row and create a new one (a new id, a new secret)
create table if not exists attendance_devices (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  name text not null,
  kind text not null default 'entrance_xp' check (kind in ('entrance_xp')),
  secret_sealed text not null,
  -- plant Internet addresses (comma separated): a punch from one of them is marked "plant Wi-Fi". A sign, never a block
  wifi_ips text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by text,
  -- the device's clock as measured from the last scan whose code was genuine (step in the URL vs server time), seconds; + = ahead
  last_scan_at timestamptz,
  last_drift_s integer
);
create index if not exists attendance_devices_plant on attendance_devices (plant_id) where revoked_at is null;

-- plan §10 "attendance_events": one row per punch. `at` / `direction` are what was received and never change; `cur_at` / `cur_dir` /
-- `voided_at` are the current values after a manager's fixes (every fix is a row of attendance_fixes). Never hard-deleted
create table if not exists attendance_events (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  direction text not null check (direction in ('in', 'out')),
  at timestamptz not null,
  source text not null check (source in ('qr', 'manual')),
  device_id text references attendance_devices(id),
  step bigint,
  drift_s integer,
  ip text not null default '',
  plant_wifi boolean,
  created_by text not null default '',
  reason text not null default '',
  created_at timestamptz not null default now(),
  cur_at timestamptz not null,
  cur_dir text not null check (cur_dir in ('in', 'out')),
  voided_at timestamptz,
  -- the Adkanit card the worker held when the punch was recorded (frozen: cards are recycled); null = no card then, the export takes
  -- the card the worker holds at export time
  card_no integer,
  -- the passkey that confirmed it (null: manual, or the plant does not require the phone's identification)
  passkey_id text
);
create index if not exists attendance_events_plant_at on attendance_events (plant_id, cur_at);
create index if not exists attendance_events_user on attendance_events (user_id, cur_at);
-- a code can be used once by the same worker
create unique index if not exists attendance_events_replay on attendance_events (user_id, device_id, step) where source = 'qr';

-- every scan, accepted or refused: the rate limit and the device clock measurement
create table if not exists attendance_attempts (
  id bigserial primary key,
  plant_id text,
  user_id text not null,
  device_id text not null default '',
  step bigint,
  result text not null,
  drift_s integer,
  ip text not null default '',
  at timestamptz not null default now()
);
create index if not exists attendance_attempts_user on attendance_attempts (user_id, at);

-- plan §10 "attendance_fixes": who, when, why, before / after. kind add = a manual punch, fix = time or direction changed, void = marked
-- deleted (the event stays)
create table if not exists attendance_fixes (
  id bigserial primary key,
  plant_id text not null references plants(id) on delete cascade,
  event_id text not null references attendance_events(id),
  kind text not null check (kind in ('add', 'fix', 'void')),
  before jsonb,
  after jsonb,
  reason text not null,
  by_user text not null,
  at timestamptz not null default now()
);
create index if not exists attendance_fixes_event on attendance_fixes (event_id);

-- "ייצוא לעדכנית": one row per downloaded adclock.dat, the file kept as it was sent (re-download of a batch)
create table if not exists attendance_exports (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  date_from date not null,
  date_to date not null,
  again boolean not null default false,
  lines integer not null,
  file text not null,
  created_by text not null,
  created_at timestamptz not null default now()
);
create index if not exists attendance_exports_plant on attendance_exports (plant_id, created_at);

-- which punches went into which batch: a punch is in one batch unless the manager explicitly re-exports it
create table if not exists attendance_export_items (
  export_id text not null references attendance_exports(id) on delete cascade,
  event_id text not null references attendance_events(id),
  primary key (export_id, event_id)
);
create index if not exists attendance_export_items_event on attendance_export_items (event_id);

-- per plant: "חובה זיהוי בטלפון" — no row = required (the default for GOLD FLOW workers); the owner / administrator can turn it off when
-- a phone model fails
create table if not exists attendance_settings (
  plant_id text primary key references plants(id) on delete cascade,
  require_passkey boolean not null default true,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- a worker's phone (WebAuthn platform credential, user verification required). Up to 2 live per worker; a manager revokes
create table if not exists attendance_passkeys (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  public_key text not null,
  counter bigint not null default 0,
  transports text not null default '',
  label text not null default '',
  created_by text not null default '',
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by text
);
create index if not exists attendance_passkeys_user on attendance_passkeys (user_id) where revoked_at is null;

-- "רישום טלפון": a one-time link a manager makes for one worker (15 minutes, single use). Only the token's hash is kept
create table if not exists attendance_enroll_links (
  token_hash text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  created_by text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);

-- WebAuthn challenges: single use, 2 minutes (punch) / 15 (registration); a punch challenge is bound to the kiosk, step and in/out
create table if not exists attendance_challenges (
  id text primary key,
  plant_id text not null,
  user_id text not null,
  kind text not null check (kind in ('register', 'punch')),
  challenge text not null,
  bound text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz
);
create index if not exists attendance_challenges_user on attendance_challenges (user_id, created_at);
