-- The one app (the owner 2.12.2026: "Upgrade the app so it contains everything"; docs/specs/one-app.md §5, bridge docs/specs/one-app-bridge.md §5.3).
-- Every action the phone queues carries a clientId made on the phone. The first answer is kept here, so a phone that lost the answer
-- and sends again gets the same answer and nothing runs twice (no second scan, no second signature).
-- status 0 = running now (a second request waits: 429 Retry-After); otherwise the HTTP status that was answered.
-- Code: src/lib/mes/app-api.server.ts. Behind the plant module new_app.
-- app_files: a photo / document / signature the phone uploaded before its action (bridge §5.2). The phone names it by its own id
-- (local), the site answers with file_id; the same local id again returns the same file_id. stored = a private Blob ref ("blob:…"), or the
-- data URL itself where no Blob is configured (tests, as saveDataUrl does).
-- Additive only. Down (manual): drop table app_files; drop table app_actions;
set local lock_timeout = '5s';

create table if not exists app_actions (
  plant_id text not null references plants(id) on delete cascade,
  client_id text not null check (client_id ~ '^[0-9A-Za-z-]{8,64}$'),
  action text not null,
  -- who sent it: the user id, or device:<driver_devices.id> for a truck phone
  actor text not null,
  status integer not null default 0,
  response jsonb,
  -- the phone's own time of the action, and where it was, as sent (bridge §5.3)
  client_at timestamptz,
  here jsonb,
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  primary key (plant_id, client_id)
);
create index if not exists app_actions_plant_created_idx on app_actions (plant_id, created_at);

create table if not exists app_files (
  plant_id text not null references plants(id) on delete cascade,
  local_id text not null check (local_id ~ '^[0-9A-Za-z-]{8,64}$'),
  file_id text not null unique,
  kind text not null check (kind in ('photo', 'document', 'signature')),
  mime text not null check (mime in ('image/jpeg', 'image/png')),
  bytes integer not null check (bytes > 0 and bytes <= 4194304),
  stored text not null,
  actor text not null,
  created_at timestamptz not null default now(),
  primary key (plant_id, local_id)
);
