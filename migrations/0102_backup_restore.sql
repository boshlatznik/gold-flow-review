-- שחזור גיבוי לעותק נפרד (משתמש, 19.10.2026: "שחזור בלחיצת כפתור אחת על כל אחד מהגיבויים — אישור נוסף עם סיסמה";
-- נבחרה הדרך הבטוחה: הגיבוי משוחזר לענף נפרד ב־Neon, האתר החי לא נוגע; המעבר אליו — צעד שני, ב־Neon).
-- סיסמת השחזור נשמרת רק כ־hash (scrypt); אחרי 5 ניסיונות שגויים — נעילה לשעה.
create table if not exists backup_settings (
  plant_id text primary key references plants(id) on delete cascade,
  restore_hash text not null default '',
  set_at timestamptz,
  set_by text not null default '',
  failed_count integer not null default 0,
  failed_at timestamptz
);

-- כל שחזור: מי ביקש, איזה גיבוי, לאיזה ענף, ומה יצא (.github/workflows/restore.yml רושם את התוצאה בסוף)
create table if not exists backup_restores (
  id text primary key,
  plant_id text not null default '',
  day date,
  backup_run_id text not null default '',
  requested_by text not null default '',
  requested_at timestamptz not null default now(),
  status text not null default 'requested',
  branch_name text not null default '',
  branch_url text not null default '',
  run_url text not null default '',
  note text not null default ''
);
create index if not exists backup_restores_at_idx on backup_restores (requested_at desc);
