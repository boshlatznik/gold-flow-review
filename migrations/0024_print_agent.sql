-- סוכן הדפסה: מחשב במפעל שמושך עבודות הדפסה מהענן ושולח אותן למדפסות ברשת המקומית.

create table if not exists print_agents (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  name text not null default '',
  -- המפתח עצמו לא נשמר, רק ה־SHA-256 שלו
  token_hash text not null unique,
  computer text not null default '',
  version text not null default '',
  last_seen timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists print_agents_plant_idx on print_agents (plant_id);

-- מדפסת שהסוכן מצא: לאיזה סוכן היא שייכת, ומה הדגם שלה
alter table printers add column if not exists agent_id text;
alter table printers add column if not exists model text not null default '';

-- תור ההדפסה: עבודה נשמרת כאן עם התוכן, והסוכן לוקח אותה
alter table print_jobs add column if not exists target text not null default '';
alter table print_jobs add column if not exists format text not null default '';
alter table print_jobs add column if not exists payload text;
alter table print_jobs add column if not exists agent_id text;
alter table print_jobs add column if not exists claimed_at timestamptz;
alter table print_jobs add column if not exists finished_at timestamptz;
alter table print_jobs add column if not exists error text not null default '';

create index if not exists print_jobs_queue_idx on print_jobs (plant_id, status, created_at);
