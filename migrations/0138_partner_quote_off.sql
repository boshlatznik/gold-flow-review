-- ספק או לקוח ברשימת קליטת המיילים אפשר להשבית (בעלים, 1.11.2026). ההיסטוריה נשארת, והשורה לא נוצרת מחדש.
-- הצעת מחיר מבוטלת: quotes.status = 'cancelled' (טקסט, בלי עמודה חדשה).
alter table partners add column if not exists active boolean not null default true;
