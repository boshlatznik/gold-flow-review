-- דף הגיבוי בניהול (משתמש, 19.10.2026: "דף גיבוי עם מידע רלוונטי, הורדות של קבצים כשצריך").
-- backup_runs: כל ריצה של הגיבוי הלילי בענן (.github/workflows/backup.yml רושם את עצמו בסוף, עם הגודל והקישור).
-- backup_copies: העותק המקומי במחשב במפעל (GOLD-SERVER) — מדווח דרך מפתח סוכן ההדפסה של אותו מחשב.
create table if not exists backup_runs (
  id text primary key,
  day date not null,
  made_at timestamptz not null default now(),
  status text not null default 'ok',
  db_bytes bigint not null default 0,
  code_bytes bigint not null default 0,
  files integer not null default 0,
  commit_sha text not null default '',
  run_url text not null default '',
  note text not null default ''
);
create index if not exists backup_runs_made_idx on backup_runs (made_at desc);

create table if not exists backup_copies (
  agent_id text primary key references print_agents(id) on delete cascade,
  plant_id text not null references plants(id) on delete cascade,
  computer text not null default '',
  reported_at timestamptz not null default now(),
  dir text not null default '',
  kept integer not null default 0,
  latest_day text not null default '',
  total_bytes bigint not null default 0,
  free_bytes bigint not null default 0,
  error text not null default ''
);
