-- תיבת ההזמנות: מתי הייתה המשיכה המוצלחת האחרונה (התחברה לגוגל וקראה את התיבה), והתראה למשימות כשהיא נעצרה.
-- 18.11.2026: לא נקלט כלום מאז 7.11 12:42 — המשיכה רצה רק מהפנייה של הסוכן ב־GOLD-SERVER, והוא הפסיק לפנות, בלי שום התראה.
alter table mailboxes add column if not exists last_ok_pull_at timestamptz;
-- התראה אחת לתיבה ביום (משימה לבעלים), ונסגרת כשהמשיכה חוזרת
alter table mailboxes add column if not exists stale_alert_day date;
alter table mailboxes add column if not exists stale_task_id text;
-- משיכה שהסתיימה בלי שגיאה כללית עד היום — נחשבת מוצלחת
update mailboxes set last_ok_pull_at = last_pull_at where last_ok_pull_at is null and last_pull_at is not null and last_error = '';
