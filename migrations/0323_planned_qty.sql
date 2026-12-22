-- DISPATCH-V2 (the owner 1.12.2026, דרך ה־CTO): הסידור משבץ כמות של פקע, לא מספרי משטחים. המשטחים עצמם נקבעים רק בהעמסה,
-- כשהמחסנאי סורק אותם על המשאית: כל משטח של הפקע נספר לכמות שתוכננה.
-- plan_pallets = כמה משטחים (ברירת המחדל), plan_qty = כמה יחידות (לבחירה). שניהם ריקים = המשמעות הישנה (wo_ids, ריק = כל מה שבממתין).
-- תוספת בלבד: שורות קיימות לא משתנות.
alter table truck_planned_jobs add column if not exists plan_pallets integer;
alter table truck_planned_jobs add column if not exists plan_qty integer;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'truck_planned_jobs_plan_positive') then
    alter table truck_planned_jobs add constraint truck_planned_jobs_plan_positive
      check ((plan_pallets is null or plan_pallets > 0) and (plan_qty is null or plan_qty > 0));
  end if;
end $$;
