-- שחרור מכונה בהפסקת צהריים ובסוף יום (בעלים 17.11): התשובות של העובדים לשאלה "לשחרר את המכונה?".
-- release = שוחררה בתשובה, continue = ממשיכים (בהפסקה: lunch_minute = "ההפסקה שלי ב־"), auto = אין תשובה ושוחררה לבד.
-- מהתשובות נלמדת שעת ההפסקה של המפעל (rules/machine-break.ts).
create table if not exists machine_breaks (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  run_id text not null,
  machine_id text not null,
  kind text not null check (kind in ('lunch', 'eod')),
  answer text not null check (answer in ('release', 'continue', 'auto')),
  at timestamptz not null default now(),
  lunch_minute integer,
  actor_id text
);
create index if not exists machine_breaks_run_idx on machine_breaks (run_id);
create index if not exists machine_breaks_plant_at_idx on machine_breaks (plant_id, at);
-- הסריקה של ריצות פתוחות במפעל (נקראת כשמסך תחנה או תור נפתח)
create index if not exists runs_open_idx on runs (plant_id) where phase in ('setup', 'run');
