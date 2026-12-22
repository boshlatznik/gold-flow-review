-- מיקומי מבלטים מקובץ הבדיקה הפיזית: מיקום מערכת הפירוק (לפעמים במקום אחר), תאריך הבדיקה האחרונה,
-- ושאלה פתוחה כשהמבלט רשום ביותר ממקום אחד (JSON: { die: [...], strip: [...] } — עד שעונים במחסן המבלטים)
alter table dies add column if not exists strip_location text not null default '';
alter table dies add column if not exists location_checked date;
alter table dies add column if not exists location_question text;
