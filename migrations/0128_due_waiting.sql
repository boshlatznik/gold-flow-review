-- "ממתין ללא תאריך" (בעלים, 29.10.2026: "תוסיף אפשרות - ממתין ללא תאריך"): ההזמנה מחכה לתאריך אספקה מהלקוח.
--   orders.due_waiting      — אין תאריך כרגע: בלי התראות איחור ובלי סיכון, ובכל מסך מוצג "ממתין ללא תאריך".
--                             orders.due_date נשאר (not null) — התאריך האחרון, למקור ולסדר; בחירת תאריך בחלון מנקה את ההמתנה.
--   פקע עם תאריך משלה (work_orders.due_date, אחרי ביטול שינוי) לא ממתינה.
--   delivery_slips.from_waiting / to_waiting — שינוי מ"ממתין" או אל "ממתין" (to_date = from_date, כי העמודה not null).
alter table orders add column if not exists due_waiting boolean not null default false;
alter table delivery_slips add column if not exists from_waiting boolean not null default false;
alter table delivery_slips add column if not exists to_waiting boolean not null default false;
