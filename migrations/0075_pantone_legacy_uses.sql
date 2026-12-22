-- מחסן צבע: הפנטונים בפקעות של המערכת הישנה (שלוש השנים האחרונות) — מהמאפיין "צבעים" (PR_CLR) בתחנת ההדפסה.
-- רשימה בלבד, לא ייבוא פקעות: שורה לכל פקע ישנה ולכל פנטון שכתוב בה. הסוכן שולח הכל מחדש (הראשונה מוחקת).
create table if not exists pantone_legacy_uses (
  plant_id text not null references plants(id) on delete cascade,
  poid text not null,
  code text not null,
  coated text not null default '',
  -- הטקסט כמו שנכתב בישנה ("P186 + שחור")
  colors text not null default '',
  customer text not null default '',
  item_code text not null default '',
  used_on date,
  qty bigint not null default 0,
  primary key (plant_id, poid, code, coated)
);
create index if not exists pantone_legacy_uses_code_idx on pantone_legacy_uses (plant_id, code, coated, used_on desc);
