-- מה מוצג היום במסכי הפתיחה והשחרור במערכת הישנה (מהסנכרון) — להשוואה שורה מול שורה עם החדשה.
-- screen: 'open' (מסך פתיחת הפקע — קובץ שמחכה) / 'release' (מסך השחרור). kind: סוג הפקע בישנה (A / C גיליון / E חלק בגיליון).
-- sheet: לחלק בגיליון (E) — פקע הגיליון (C) שלו. נכתב רק בכתיבה פעילה; לא משנה פקעות.
create table if not exists legacy_screens (
  plant_id text not null references plants(id) on delete cascade,
  screen text not null,
  poid text not null,
  kind text not null default '',
  sheet text not null default '',
  item text not null default '',
  updated_at timestamptz not null default now(),
  primary key (plant_id, screen, poid)
);

-- עד הריצה המלאה הראשונה: מסך השחרור בישנה = פקעות מהישנה שבטיוטה וממשיכות להתעדכן משם (הייבוא שיקף אותן כמו שהן שם)
insert into legacy_screens (plant_id, screen, poid, kind, item)
select w.plant_id, 'release', w.legacy_no, '', coalesce(o.item_code, '')
from work_orders w join orders o on o.id = w.order_id
where w.status = 'draft' and w.legacy_sync and coalesce(w.legacy_no, '') <> ''
on conflict (plant_id, screen, poid) do nothing;
