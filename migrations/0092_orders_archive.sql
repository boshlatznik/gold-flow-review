-- הזמנות בארכיון (14.10.2026, החלטת המשתמש): מוסתרות מלשונית "הזמנות" וממסכי הפתיחה והשחרור, ונשמרות להיסטוריה.
-- הסנכרון מהמערכת הישנה לא מחזיר אותן. בשוטף הלשונית מציגה 18 חודשים אחרונים.
alter table orders add column if not exists archived_at timestamptz;

-- עד סוף 2023 (לפי תאריך האספקה) — לארכיון, חוץ ממה שעל הרצפה עכשיו (שוחררה / מוחזקת)
update orders o set archived_at = now()
where o.archived_at is null and o.due_date < date '2024-01-01'
  and not exists (select 1 from work_orders w where w.order_id = o.id and w.status in ('released', 'held'));
