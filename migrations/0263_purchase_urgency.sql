-- הזמנת רכש לספק: רמת דחיפות (בעלים 22.11.2026: "במסמך ההזמנה צריך להכניס את רמת הדחיפות, ולבקש מהספק לאשר תאריך לפי הדחיפות").
-- שתי רמות: regular (רגיל, ברירת המחדל) · urgent (דחוף). מוסיף בלבד; הזמנות קיימות נשארות "רגיל".
alter table purchase_orders add column if not exists urgency text not null default 'regular';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'purchase_orders_urgency_check') then
    alter table purchase_orders add constraint purchase_orders_urgency_check check (urgency in ('regular', 'urgent'));
  end if;
end $$;
