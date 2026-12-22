-- הגדרות מדינה למפעל (CTO 9.12: "מע״מ, מטבע ואזור זמן לכל מפעל"; מסמך 22). רק הוספה.
--
-- plants.vat_rate: שיעור המע״מ של המפעל (0.18 = 18%). ברירת המחדל 0.18 — אות הזהב, מפעלי הניסיון ומפעל שנוצר בלי הערך נשארים בדיוק כמו היום.
--   מפעל שנפתח ב־/start מקבל את הערך של המדינה שבחר (rules/plant-locale.ts COUNTRY_VAT). הצעות ומחירון ספקים: המע״מ הזה (לא 0.18 קבוע).
-- plants.currency / time_zone / country נוספו ב־0343 ("" — לא נקבע). כאן: מפעל שאינו נפתח באשף (edition 'internal': אות הזהב ובדיקות)
--   מקבל את ערכי אות הזהב במפורש (ILS / Asia/Jerusalem / IL), כדי שקוד שקורא את העמודות לא יצטרך לנחש. רק במקום שהעמודה ריקה.
--   מפעלי ניסיון (trial_plants) לא נוגעים: הם נשארים ריקים, וקוד שקורא ריק מקבל את ערכי אות הזהב (rules/plant-locale.ts) — כמו קודם.
-- start_it_invites: "שלחו את הקישור לאיש ה־IT" (אשף /start, שלב 5): נרשמת כל שליחה (מי, לאן, מתי) להגבלת קצב — המייל יוצא ממערכת
--   GOLD FLOW לכתובת שהבעלים הקליד, ולכן לא יותר משלוש ביום למפעל ולא יותר מאחת בדקה. אין בטבלה קוד חיבור (רק הגיבוב שלו נשמר ב־server_pair_codes).
alter table plants add column if not exists vat_rate numeric(5,4) not null default 0.18;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'plants_vat_rate_range') then
    alter table plants add constraint plants_vat_rate_range check (vat_rate >= 0 and vat_rate <= 0.5);
  end if;
end $$;

update plants set currency = 'ILS' where currency = '' and edition = 'internal' and not exists (select 1 from trial_plants t where t.plant_id = plants.id);
update plants set time_zone = 'Asia/Jerusalem' where time_zone = '' and edition = 'internal' and not exists (select 1 from trial_plants t where t.plant_id = plants.id);
update plants set country = 'IL' where country = '' and edition = 'internal' and not exists (select 1 from trial_plants t where t.plant_id = plants.id);

create table if not exists start_it_invites (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null references "user"(id) on delete cascade,
  to_email text not null,
  sent_at timestamptz not null default now()
);
create index if not exists start_it_invites_plant_idx on start_it_invites (plant_id, sent_at desc);
