-- קליטת הזמנות מהמייל: סגירה אוטומטית של כפילות ודאית (content-match.server.ts) — מתג לכל מפעל, כבוי כברירת מחדל
-- (בעלים 22.11.2026: "סגירה אוטומטית יוצאת כבויה; אני מדליק בעצמי"). כבוי: הפריט ממתין בתור כ"כבר נפתחה", כמו קודם.
alter table plants add column if not exists intake_auto_close_duplicates boolean not null default false;
