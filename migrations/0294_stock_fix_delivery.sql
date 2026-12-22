-- LOGIX שלב 3: היתרה ממסירה חלקית חוזרת למלאי כתיקון מלאי (stock_fixes, 0259) עם תנועת 'stock' בפקע, שאפשר לבטל.
-- הקישור לתעודה, כדי שביטול קבלה יבטל גם את ההחזרה. תוספת בלבד, nullable.
alter table stock_fixes add column if not exists delivery_id text;
create index if not exists stock_fixes_delivery_idx on stock_fixes (delivery_id) where delivery_id is not null;
