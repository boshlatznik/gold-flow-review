-- צילום לילי של pg_stat_statements (מפרט 05A, 22.11.2026): 30 השאילתות הכבדות לפי זמן כולל. הספירה בשרת המסד מתאפסת כש־Neon נרדם,
-- ולכן הצילום הוא הרישום היחיד שנשאר. מוסיף בלבד.
create table if not exists query_stats_snapshots (
  id bigserial primary key,
  at timestamptz not null default now(),
  payload jsonb not null
);
create index if not exists query_stats_snapshots_at_idx on query_stats_snapshots (at desc);
