-- תעודה אחת בחשבשבת = מסמך אחד כאן (בעלים 3.11.2026: "תאחד למסמך אחד את כל המסמכים המיותרים").
-- hash_note_no: מספר התעודה בחשבשבת של מסמך H שמחזיק תעודה אחת. אינדקס ייחודי, כדי ששני מסמכים לא יחזיקו את אותה תעודה.
-- מסמך H של פקע עם כמה תעודות נשאר בלי מספר. מילוי ההיסטוריה דולג על מספר שמופיע ביותר ממסמך אחד: אלה מחכים לאיחוד.
alter table deliveries add column if not exists hash_note_no text not null default '';
create unique index if not exists deliveries_hash_note_once on deliveries (plant_id, hash_note_no) where hash_note_no <> '';

with single as (
  select id, plant_id, substring(internal_note from '^יצא בחשבשבת: (\d+) \([\d,]+, \d\d\.\d\d\.\d\d\)$') as n
  from deliveries
  where doc_no like 'H%' and hash_note_no = ''
),
named as (
  select s.id, s.plant_id, s.n from single s
  where s.n is not null
    and not exists (
      select 1 from deliveries o
      where o.plant_id = s.plant_id and o.id <> s.id and o.doc_no like 'H%' and o.internal_note ~ ('(: | · )' || s.n || ' \(')
    )
)
update deliveries d set hash_note_no = named.n from named where d.id = named.id;

-- הפרטים של השורה כמו שהם בתעודה בחשבשבת ("HONEY SWEET - מכסה"). בפקעות מהמערכת הישנה הפרטים של ההזמנה ריקים,
-- ובלעדיהם שתי שורות של אותו מק״ט נראות אותו דבר. ריק = הפרטים של ההזמנה, כמו עד היום.
alter table delivery_lines add column if not exists details text not null default '';

-- יומן האיחודים, עם כל מה שצריך כדי להחזיר: המסמכים המקוריים, ואיזו שורה ואירוע היו בכל אחד.
-- note_no ריק: ריצה שרק מילאה פרטים במסמכים שלא אוחדו.
create table if not exists hash_note_merges (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  note_no text not null default '',
  doc_no text not null default '',
  jobs text not null default '',
  snapshot jsonb not null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by_name text not null default ''
);
create index if not exists hash_note_merges_plant_idx on hash_note_merges (plant_id, created_at desc);
