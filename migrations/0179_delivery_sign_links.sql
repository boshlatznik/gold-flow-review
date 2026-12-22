-- קישור חד פעמי לחתימת לקוח (בעלים 5.11; 9.11: סוגר מיד). נשרף בחתימה ולא בפתיחה, כי תוכנות שבודקות קישורים פותחות אותו לבד.
-- במסד נשמר רק ה־hash. קישור פעיל אחד לתעודה.
create table if not exists delivery_sign_links (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  delivery_id text not null references deliveries(id) on delete cascade,
  token_hash text not null unique,
  expires_at timestamptz not null,
  sent_to text not null default '',
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  opened_at timestamptz,
  used_at timestamptz,
  revoked_at timestamptz,
  problem_at timestamptz,
  problem_text text not null default '',
  signer_ip text not null default '',
  signer_agent text not null default ''
);
create unique index if not exists delivery_sign_links_active_idx on delivery_sign_links (delivery_id) where used_at is null and revoked_at is null;
