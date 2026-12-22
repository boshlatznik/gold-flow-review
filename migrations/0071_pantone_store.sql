-- מחסן צבע פנטונים: פנטון אחד = מספר / שם + מצופה (C) / לא מצופה (U).
-- official: הפורמולה הרשמית (לעיון; נכנסת ידנית או מצילום הספר — לא מהרשת). ours: מה שהדפס הגיע אליו — מוצעת בפעם הבאה.
-- ours שונה מ־official נשמר כתיקון, לא דורס אותה. פורמולה = JSON של [{base, pct}], סכום 100.
-- balance_kg: היתרה במחסן, בקפיצות של חצי קילו. last_*: שימוש אחרון ולאיזו פק״ע.
create table if not exists pantones (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  code text not null,
  coated text not null default '',
  official text not null default '',
  ours text not null default '',
  ours_at timestamptz,
  ours_by text not null default '',
  ours_wo_no text not null default '',
  balance_kg numeric(8, 1) not null default 0,
  last_used_at timestamptz,
  last_wo_id text,
  last_wo_no text not null default '',
  created_at timestamptz not null default now(),
  unique (plant_id, code, coated)
);
create index if not exists pantones_plant_idx on pantones (plant_id, last_used_at desc);

-- היסטוריה: החזרה (return), עדכון ספירה (count), פורמולה שלנו / רשמית (ours / official)
create table if not exists pantone_moves (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  pantone_id text not null references pantones(id) on delete cascade,
  wo_id text,
  wo_no text not null default '',
  kind text not null,
  kg numeric(8, 1),
  balance_after numeric(8, 1),
  note text not null default '',
  by_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists pantone_moves_idx on pantone_moves (pantone_id, created_at desc);
