-- בקרה סביב הקליטה לחשבשבת (בעלים 2.11.2026: "מערכת שתמנע שגיאות"):
-- hash_guard — מה הבדיקה לפני השליחה מצאה · hash_check — מה הבדיקה אחרי הקליטה מצאה ('' לא נבדק, ok תקין)
-- guard_mode — warn מתריעה בלבד · block עוצרת תעודה בעייתית · last_backup — הדיווח האחרון של גיבוי חברת החשבשבת
alter table deliveries add column if not exists hash_guard text not null default '';
alter table deliveries add column if not exists hash_check text not null default '';
alter table hash_sync add column if not exists guard_mode text not null default 'warn';
alter table hash_sync add column if not exists last_backup text not null default '';
