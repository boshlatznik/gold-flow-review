-- הערת עובד בשפה אחרת (תאית, הינדי, אנגלית) מגיעה למסעדה בעברית (בעלים 12.11.2026: "למסעדה ישלח הכל בעברית").
-- note נשאר כפי שהעובד כתב; note_he — התרגום, כשההערה לא בעברית. רק מוסיף
alter table meal_orders add column if not exists note_he text not null default '';
