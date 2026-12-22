-- שלבי ייצור לכל מפעל. עד עכשיו השלבים היו רשימה קבועה בקוד (CENTERS ב־catalog.ts).
-- מעכשיו: השלבים המובנים נזרעים לכל מפעל, והמנהל יכול להוסיף שלבים, לשנות שם, לסדר,
-- להעביר עמודה במסך הניתוב, להגדיר תוויות מיכל, ולהסיר (השבתה, או מחיקה לשלב חדש שלא היה בשימוש).
--
-- id: לשלב מובנה המזהה הקיים (print, die...). שלב חדש: 's-' + אקראי, ייחודי בכל המערכת.
-- col: העמודה במסך הניתוב (0/1/2). position: הסדר בתוך העמודה.
-- box_labels: בשלב הזה מדפיסים תוויות מיכל (קודם: רשימה קבועה בקוד).

create table if not exists plant_stages (
  plant_id text not null references plants(id) on delete cascade,
  id text not null,
  name text not null,
  col smallint not null default 0 check (col between 0 and 2),
  position integer not null default 0,
  active boolean not null default true,
  builtin boolean not null default false,
  box_labels boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (plant_id, id)
);

create index if not exists plant_stages_order_idx on plant_stages (plant_id, col, position);

insert into plant_stages (plant_id, id, name, col, position, builtin, box_labels)
select p.id, s.id, s.name, s.col, s.position, true, s.box_labels
from plants p
cross join (values
  ('print', 'הדפסה', 0, 0, false),
  ('foil', 'פויל', 0, 1, false),
  ('windows', 'חלונות', 0, 2, false),
  ('pack', 'אריזה', 0, 3, true),
  ('prepress', 'קדם דפוס', 1, 0, false),
  ('die', 'שטאנץ', 1, 1, false),
  ('lam', 'למינציה', 1, 2, false),
  ('glue', 'הדבקה', 1, 3, true),
  ('ship', 'ממתין למשלוח', 1, 4, false),
  ('paper', 'נייר', 2, 0, false),
  ('cut', 'חיתוך', 2, 1, true),
  ('uv', 'UV', 2, 2, false),
  ('mount', 'הצמדה', 2, 3, false),
  ('recv', 'קבלה', 2, 4, false)
) as s(id, name, col, position, box_labels)
on conflict (plant_id, id) do nothing;
