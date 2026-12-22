-- פורמט התאריך של המפעל (הבעלים 16.12.2026: "בישראל קוראים תאריך יום/חודש/שנה"; "להוספה באשף ההקמה פורמט התאריך"). רק הוספה.
--
-- plants.date_format: 'dd/mm/yyyy' | 'dd.mm.yyyy' | 'mm/dd/yyyy' | 'yyyy-mm-dd', או '' = לפי המדינה (ישראל DD/MM/YYYY; rules/plant-locale.ts
--   dateFormatOf). כל תאריך שהמסכים מציגים ומקבלים (fmtDate, שדות התאריך) הולך לפיו, ולא לפי השפה או האזור של הדפדפן.
--   אות הזהב ומפעלים קיימים נשארים ריקים = לפי המדינה. מפעל חדש בוחר באשף /start (שלב המפעל).
-- Down (ידני): alter table plants drop column date_format;
set local lock_timeout = '5s';

alter table plants add column if not exists date_format text not null default '';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'plants_date_format_chk') then
    alter table plants add constraint plants_date_format_chk check (date_format in ('', 'dd/mm/yyyy', 'dd.mm.yyyy', 'mm/dd/yyyy', 'yyyy-mm-dd')) not valid;
  end if;
end $$;
