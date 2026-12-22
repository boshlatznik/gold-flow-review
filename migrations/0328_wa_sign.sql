-- Signing delivery notes by WhatsApp, for customers (the owner 2.12.2026: "Also an option to sign delivery notes by WhatsApp, for customers.
-- The customer card is marked 'signs by WhatsApp' ... When the customer opens the signing page, they see all their notes";
-- docs/specs/whatsapp-sign.md, approved by the CTO 2.12). Code: src/lib/mes/wa-sign.server.ts, api/wa-sign.ts, rules/wa-sign.ts, /w/<token>.
-- Sending to a customer is sending outside: OFF by default. No row in wa_sign_settings = off; enabled defaults to false, dry_run to true.
-- The WhatsApp messages themselves are rows of meal_wa_jobs (idem wsign:<link id>), so the full chat id lives only there; these tables
-- keep the last 4 digits. Only token hashes are stored.
-- Additive only. Down (manual): drop table wa_sign_pending, wa_sign_hits, wa_sign_events, wa_sign_links, wa_sign_settings;
-- alter table customer_contacts drop column wa_signer; alter table customers drop column notes_wa_sign, drop column notes_wa_when;
set local lock_timeout = '5s';

-- the customer card: "חותם בוואטסאפ", and when to send (on issue — the CTO's default — or only from the office)
alter table customers add column if not exists notes_wa_sign boolean not null default false;
alter table customers add column if not exists notes_wa_when text not null default 'issue';
-- the signers: the customer's contacts marked as signing by WhatsApp (several per customer), each with their own mobile
alter table customer_contacts add column if not exists wa_signer boolean not null default false;

create table if not exists wa_sign_settings (
  plant_id text primary key references plants(id) on delete cascade,
  -- the plant's master switch (owner only): nothing goes to a customer until the owner turns it on
  enabled boolean not null default false,
  -- test mode: jobs are created as dry runs (logged, not sent)
  dry_run boolean not null default true,
  link_hours integer not null default 72 check (link_hours between 4 and 72),
  -- notes of one customer issued within this many minutes go as one message
  batch_minutes integer not null default 10 check (batch_minutes between 0 and 60),
  quiet_from text not null default '20:00',
  quiet_to text not null default '07:00',
  -- automatic messages per signer per Israeli day
  per_signer_day integer not null default 3 check (per_signer_day between 1 and 20),
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

-- one link per signer: plant + customer + contact (phone). Lists the customer's open notes live, never a fixed set
create table if not exists wa_sign_links (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  customer text not null,
  contact_id text not null,
  phone_tail text not null default '',
  signer_name text not null default '',
  token_hash text not null unique,
  -- 'issue' (automatic) or 'office'
  origin text not null default 'office',
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  revoked_reason text not null default '',
  opened_at timestamptz,
  last_seen_at timestamptz,
  wa_job_id text
);
create unique index if not exists wa_sign_links_live_idx on wa_sign_links (plant_id, contact_id) where revoked_at is null;
create index if not exists wa_sign_links_customer_idx on wa_sign_links (plant_id, customer);

-- the audit log: send, send_failed, open, doc_open, sign, partial, problem, revoke, rate_limited, expired_hit
create table if not exists wa_sign_events (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  link_id text,
  delivery_id text,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  ip text not null default '',
  agent text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists wa_sign_events_link_idx on wa_sign_events (link_id, created_at);
create index if not exists wa_sign_events_delivery_idx on wa_sign_events (delivery_id) where delivery_id is not null;

-- rate limits: hits per key per minute (key = what is limited: a token's views or signings, an IP's bad tokens). Pruned after a day
create table if not exists wa_sign_hits (
  key text not null,
  bucket timestamptz not null,
  n integer not null default 0,
  primary key (key, bucket)
);

-- notes issued for a customer that signs by WhatsApp, waiting for the batching window (one message for several notes)
create table if not exists wa_sign_pending (
  delivery_id text primary key references deliveries(id) on delete cascade,
  plant_id text not null references plants(id) on delete cascade,
  customer text not null,
  issued_at timestamptz not null default now()
);
create index if not exists wa_sign_pending_plant_idx on wa_sign_pending (plant_id, customer);
