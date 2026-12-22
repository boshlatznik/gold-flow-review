-- ייבוא מהמערכת הישנה (Gold-server\SQLGOLD · GOLD_LETTER_PLMS).
-- legacy_map: לכל רשומה שיובאה — מאיפה היא באה (טבלה + מזהה ישן) ומה היא בחדשה (טבלה + מזהה חדש).
--   כך אפשר לחזור ולבדוק כל רשומה מול המקור, וייבוא חוזר לא יוצר כפילות (מפתח ייחודי על המקור).
create table if not exists legacy_map (
  plant_id text not null references plants(id) on delete cascade,
  source_table text not null,
  old_id text not null,
  new_table text not null,
  new_id text not null,
  note text not null default '',
  imported_at timestamptz not null default now(),
  primary key (plant_id, source_table, old_id)
);
create index if not exists legacy_map_new_idx on legacy_map (plant_id, new_table, new_id);
