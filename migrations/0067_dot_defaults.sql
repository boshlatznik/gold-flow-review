-- ברירות מחדל לפי DOT (המבלט הפיזי): מידה סכין, סוג קרטון ויח׳ בקרטון — אחד לכל DOT.
-- מידה סכין: כשבהיסטוריה יש ערכים שונים — שאלה פתוחה (JSON) עד שעונים במחסן המבלטים.
alter table dies add column if not exists knife text not null default '';
alter table dies add column if not exists knife_question text;
alter table dies add column if not exists pack_carton text not null default '';
alter table dies add column if not exists pack_per_carton text not null default '';

-- מק״ט שקיבל אריזה משלו ("רק לפקע הזו"): בפעמים הבאות המק״ט נארז כך, בלי לשאול; שאר המק״טים על ה־DOT נשארים על אריזת ה־DOT
create table if not exists item_pack (
  plant_id text not null references plants(id) on delete cascade,
  item_code text not null,
  carton text not null default '',
  per_carton text not null default '',
  wo_no text not null default '',
  note text not null default '',
  set_at timestamptz not null default now(),
  primary key (plant_id, item_code)
);
