-- תעודת ייצוא (Packing List): שליטה מה מודפס בסיכום (הבעלים 17.12.2026: "אני רוצה שליטה האם יופיע המידע no of pallets כן או לא יסומן V"). רק הוספה.
--
-- customers.note_hide / deliveries.note_hide: רשימת שורות סיכום שלא מודפסות ולא נשלחות לחשבונית בחשבשבת:
--   'pallets' = No. of Pallets, 'boxes' = No of boxes / Quantity per Box / Total Boxes, 'weight' = Total Weight.
--   ריק (ברירת המחדל) = הכול מודפס, כמו עד היום. בכרטיס הלקוח: ברירת המחדל לתעודה חדשה; בתעודה: מה שנקבע בטיוטה.
-- Down (ידני): alter table customers drop column note_hide; alter table deliveries drop column note_hide;
set local lock_timeout = '5s';

alter table customers add column if not exists note_hide text[] not null default '{}';
alter table deliveries add column if not exists note_hide text[] not null default '{}';
