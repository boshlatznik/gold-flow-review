-- "פרטים" מהמערכת הישנה (LotID / LotID בקבצי ההזמנה): טעם, גרסה, סניף — פרט שהעובד חייב לראות.
-- שדה נפרד מ"details", שבהזמנות של המערכת החדשה הוא תקציר המפרט ונכתב מחדש בהעתקה מפקע או מהצעה
alter table orders add column if not exists lot text not null default '';

-- מה שכבר יובא לתוך details בהזמנות מהישנה עובר לשדה החדש (בהזמנות מהישנה details היה ריק לפני כן)
update orders o set lot = o.details, details = ''
where o.lot = '' and o.details <> ''
  and (o.id like 'lgo-%' or exists (select 1 from work_orders w where w.order_id = o.id and coalesce(w.legacy_no, '') <> ''));
