-- פקע מהישנה שנמחקה כאן (טיוטה שהוחזרה למסך הפתיחה) לא נוצרת מחדש בסנכרון, בכוונה. כפתור "ליצור מחדש כמו בישנה" מבקש שכן (בעלים 2.11.2026: "תוסיף את הכפתורים").
alter table legacy_refresh add column if not exists recreate boolean not null default false;
