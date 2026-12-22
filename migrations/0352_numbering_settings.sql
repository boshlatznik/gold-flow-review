-- מספור לפי מפעל (CTO 9.12.2026, GOLD FLOW כהתקנה עצמית): מפעל שמגיע ממערכת אחרת ממשיך את הסדרות שלו (הזמנות, פקעות, תעודות משלוח, מק״טים),
-- ולא מקבל מספרים כפולים מול חשבשבת והלקוחות. תוסף בלבד: ערכי ברירת המחדל הם מה שהיה בקוד, ולכן אות הזהב לא משתנה.
--
-- • number_formats: פורמט המספר שהמפעל בחר לכל סדרה (תחילית, חלק שנה, איפוס שנתי, ספרות, מפריד), JSON. ריק = המצב הנוכחי של הקוד (GL-00001 וכו').
-- • item_year: השנה שבה הוצא המק״ט האחרון, לאיפוס שנתי של מק״ט שהפורמט שלו כולל שנה.
-- • next_ship_en / ship_en_year, next_ship_aux / ship_aux_year: מספר התחלה לסדרת P (Packing List) ולסדרת A (חיוב חומר עזר) בשנה הנוכחית.
--   עד עכשיו הסדרות האלה נגזרו רק מהמספר הגבוה בטבלה; כאן יש להן רצפה, כמו ל־next_ship של סדרה M. 0 בשנה = אין רצפה (1).
--   המספר שנלקח הוא הגבוה מבין הרצפה למספר הגבוה בטבלה + 1, ולכן ברירת המחדל לא משנה כלום.
-- • numbering_log: מי שינה איזו סדרה, מה היה ומה נהיה.
-- התחילית של תעודות המשלוח P ו־A נשארת בקוד (ו־M עד שהפורמט של תעודות יופעל): היא נקראת בשמונה מקומות ובמספר אסמכתא בחשבשבת (hashDocNumber).
alter table plant_counters add column if not exists number_formats jsonb not null default '{}'::jsonb;
alter table plant_counters add column if not exists item_year integer not null default 0;
alter table plant_counters add column if not exists next_ship_en integer not null default 1;
alter table plant_counters add column if not exists ship_en_year integer not null default 0;
alter table plant_counters add column if not exists next_ship_aux integer not null default 1;
alter table plant_counters add column if not exists ship_aux_year integer not null default 0;

create table if not exists numbering_log (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  series text not null,
  old_next integer not null,
  new_next integer not null,
  old_format text not null default '',
  new_format text not null default '',
  changed_by_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists numbering_log_plant_idx on numbering_log (plant_id, created_at desc);

-- שומרים: שום מונה קיים לא השתנה, וכל מפעל מקבל פורמט ריק (המצב הנוכחי) ורצפות ריקות
do $$
declare
  v_bad integer;
begin
  select count(*) into v_bad from plant_counters
   where number_formats <> '{}'::jsonb or item_year <> 0 or next_ship_en <> 1 or ship_en_year <> 0 or next_ship_aux <> 1 or ship_aux_year <> 0;
  if v_bad <> 0 then
    raise exception '0352: % plant_counters rows are not on the defaults after the migration', v_bad;
  end if;
  select count(*) into v_bad from plant_counters where next_order < 1 or next_job < 1 or next_item < 1 or next_ship < 1 or next_comb < 1;
  if v_bad <> 0 then
    raise exception '0352: % plant_counters rows have a counter below 1', v_bad;
  end if;
end $$;
