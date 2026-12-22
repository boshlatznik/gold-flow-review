-- שליחה אוטומטית של תעודת משלוח במייל (בעלים 16.11: "בכרטיס הלקוח יהיה אפשרות בחירת המייל והאם שליחה אוטומטית - בשליחה אוטומטית
-- הוא יקבל קישור לחתימה"). כבוי לכל הלקוחות עד שמסמנים בכרטיס.
alter table customers add column if not exists notes_auto_mail boolean not null default false;
