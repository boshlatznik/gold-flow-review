-- קבוצת המשלוחים לבוט הלוגיסטיקה (הבעלים 15.12.2026: "האם יש אפשרות שתעביר הודעות מקבוצת המשלוחים לבוט המשלוחים לביצוע הסידור",
-- ובכרטיס: "כן, קריאה + תשובה בקבוצה"). הקבוצה נבחרת בניהול → משאית → בוט לוגיסטיקה; האתר קורא אותה דרך הוואטסאפ של המפעל
-- (meal_wa_jobs, idem dlv:…) וההודעות נשמרות ב־meal_wa_messages כמו כל קריאה. מוסיף בלבד.
-- Down (ידני): alter table logistics_bot drop column group_chat, drop column group_read_at;
alter table logistics_bot add column if not exists group_chat text not null default '';
alter table logistics_bot add column if not exists group_read_at timestamptz;
