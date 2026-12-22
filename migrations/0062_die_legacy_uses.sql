-- מחסן מבלטים: כל הפקעות שנחתכו בכל DOT במערכת הישנה, כרשימה בלבד (בלי לייבא אותן כפקעות).
-- מהן נספרים "פקעות" ו"שימוש אחרון" של המבלט, והן מוצגות בחלון המבלט יחד עם הפקעות של המערכת החדשה.
create table if not exists die_legacy_uses (
  plant_id text not null references plants(id) on delete cascade,
  dot_key text not null,
  poid text not null,
  customer text not null default '',
  item_code text not null default '',
  used_on date,
  qty integer not null default 0,
  primary key (plant_id, dot_key, poid)
);
