-- WhatsApp notifications to the plant's managers (the owner 2.12.2026: "WhatsApp is not only for the restaurant. It is also for running updates
-- on faults, and for approval requests of all kinds. A manager's number must be chosen to receive the requests on WhatsApp";
-- docs/specs/whatsapp-notify.md, approved by the CTO 2.12). Module `notify` (src/modules/notify).
-- Everything is OFF by default: no row in notify_settings = off, enabled defaults to false and dry_run to true. Messages go only to the
-- plant's own users chosen in notify_recipients, to members.phone. The WhatsApp jobs themselves are rows of meal_wa_jobs (idem ntf:<send id>),
-- so the full chat id lives only there; these tables keep the last 4 digits.
-- Additive only: new tables. Down (manual): drop table notify_replies, notify_sends, notify_events, notify_recipients, notify_members,
-- notify_categories, notify_settings;
set local lock_timeout = '5s';

create table if not exists notify_settings (
  plant_id text primary key references plants(id) on delete cascade,
  -- the owner's switch (and the server's NOTIFY_WA_ENABLED=true): both, or nothing is sent
  enabled boolean not null default false,
  -- test mode: jobs are created as dry runs (the worker "succeeds" without sending) and logged
  dry_run boolean not null default true,
  -- messages per plant per Israeli day; over it nothing more goes out that day
  daily_cap integer not null default 150 check (daily_cap between 1 and 1000),
  -- the daily summary, workdays, Israel time HH:MM
  digest_at text not null default '07:30',
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- per category: quiet hours, rest days, the rolling-hour limit, escalation and fault reminders (minutes outside quiet hours)
create table if not exists notify_categories (
  plant_id text not null references plants(id) on delete cascade,
  category text not null check (category in ('fault', 'approval', 'digest')),
  quiet_from text not null,
  quiet_to text not null,
  quiet_weekend boolean not null default true,
  per_hour integer not null default 4 check (per_hour between 1 and 60),
  escalate_after_min integer not null default 60 check (escalate_after_min between 0 and 1440),
  remind_after_min integer not null default 0 check (remind_after_min between 0 and 10080),
  primary key (plant_id, category)
);

-- per person: the language of the messages (empty = members.lang) and the opt-out ("הפסק" / "stop"; only the owner turns it back on)
create table if not exists notify_members (
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  lang text not null default '' check (lang in ('', 'he', 'en', 'th', 'hi')),
  opted_out_at timestamptz,
  primary key (plant_id, user_id)
);

-- the matrix: who gets which category, at which level (primary at once; escalation / escalation2 only when nobody answered).
-- kinds empty = every kind of the category
create table if not exists notify_recipients (
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  category text not null check (category in ('fault', 'approval', 'digest')),
  level text not null default 'primary' check (level in ('primary', 'escalation', 'escalation2')),
  kinds text[] not null default '{}',
  primary key (plant_id, user_id, category)
);

-- one row per open problem (dedupe_key = category:kind:thing). code = the 3-character request code while open
create table if not exists notify_events (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  category text not null check (category in ('fault', 'approval')),
  kind text not null,
  dedupe_key text not null,
  label text not null default '',
  href text not null default '',
  age_min integer,
  code text not null,
  state text not null default 'open' check (state in ('open', 'resolved')),
  opened_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  resolved_at timestamptz,
  answered_by text not null default '',
  answered_at timestamptz,
  answer text not null default ''
);
create unique index if not exists notify_events_open on notify_events (plant_id, dedupe_key) where state = 'open';
create unique index if not exists notify_events_code on notify_events (plant_id, code) where state = 'open';
create index if not exists notify_events_plant on notify_events (plant_id, state, resolved_at);

-- the send log: every message (or held one) with what it was for. A sent / dry-run row points at its WhatsApp job (wa_job_id),
-- whose status says done / failed. One row per event, person and phase, so a tick that runs twice cannot send twice
create table if not exists notify_sends (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  event_id text references notify_events(id) on delete cascade,
  user_id text not null,
  -- event: one event; digest: several in one message; daily: the daily summary; test: the test button; reply: an answer to a reply
  kind text not null check (kind in ('event', 'digest', 'daily', 'test', 'reply')),
  phase text not null default '',
  category text not null default '',
  lang text not null default 'he',
  chat_tail text not null default '',
  wa_job_id text,
  -- queued: handed to the WhatsApp queue (the job says done / failed); dry_run: test mode; held: quiet hours or the hour's limit
  status text not null check (status in ('queued', 'dry_run', 'held')),
  reason text not null default '',
  first_line text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists notify_sends_once on notify_sends (event_id, user_id, phase) where event_id is not null;
create index if not exists notify_sends_plant on notify_sends (plant_id, created_at desc);

-- replies read back from a recipient's chat, and what was done with them. msg_id once
create table if not exists notify_replies (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text,
  chat_tail text not null default '',
  msg_id text not null,
  body text not null default '',
  event_id text references notify_events(id) on delete set null,
  action text not null default '',
  result text not null default '',
  created_at timestamptz not null default now(),
  unique (plant_id, msg_id)
);
