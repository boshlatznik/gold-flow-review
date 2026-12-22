-- GOLD FLOW Server, the Hashavshevet import read (stage 14 slice, the owner 9.12: a new plant imports its customers and items from
-- Hashavshevet in the setup). Additive only:
--   • the server command list gains erp-read (a closed list; args rebuilt on the site from kind / page / company only).
--   • erp_read_pages keeps the page a server sent back, for its plant only, until the setup's import takes it (it never goes to a log).
-- Down (manual): drop table erp_read_pages; and put the old verb check back.
alter table server_commands drop constraint if exists server_commands_verb_check;
alter table server_commands add constraint server_commands_verb_check
  check (verb in ('pin', 'rollback', 'selftest', 'send-logs', 'rediscover', 'rotate-key', 'cutover', 'erp-read'));

create table if not exists erp_read_pages (
  command_id text primary key references server_commands(id) on delete cascade,
  plant_id text not null,
  server_id text not null,
  kind text not null check (kind in ('customers', 'items')),
  page integer not null,
  company text not null default '',
  rows jsonb not null default '[]'::jsonb,
  done boolean not null default false,
  received_at timestamptz not null default now()
);
create index if not exists erp_read_pages_plant on erp_read_pages (plant_id, received_at);
