-- לקוח עם הרבה כתובות (הבעלים 30.11): "נדרשת בחירת כתובת". בשיבוץ משלוח ובסריקת משטח שואלים לאיזו כתובת מוכרת, ורק אז ממשיכים.
-- תוספתי בלבד. Down (ידני): alter table customers drop column address_pick_required;
set local lock_timeout = '5s';

alter table customers add column if not exists address_pick_required boolean not null default false;
