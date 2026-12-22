-- 0272_stock_calloff_idempotency.sql — מחסן סופרמרקט, שלב 4: משיכה מהבוט (/api/bot/calloff) חוזרת על אותו מפתח מחזירה את המשיכה הקיימת. תוספתי בלבד.
alter table stock_calloffs add column if not exists idempotency_key text;
create unique index if not exists stock_calloffs_idem on stock_calloffs (plant_id, idempotency_key) where idempotency_key is not null;
