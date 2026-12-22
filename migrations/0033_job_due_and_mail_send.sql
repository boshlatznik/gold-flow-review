-- 1) תאריך אספקה לפקע בודדת.
--    work_orders.due_date ריק = הפקע הולכת לפי תאריך ההזמנה (orders.due_date), כמו היום.
--    נקבע רק כשמבטלים שינוי תאריך מפקע אחת בהזמנה שיש בה עוד פקעות פתוחות: רק היא חוזרת לתאריך הקודם.
--    שינוי תאריך חדש מנקה את הערך בכל הפקעות הפתוחות, וכולן שוב הולכות לפי ההזמנה.
alter table work_orders add column if not exists due_date date;

-- 2) שליחת תשובה במייל בלי סטטוס ביניים.
--    send_started_at: ניסיון שליחה התחיל (ההצעה עדיין 'pending'). אם אין תוצאה רשומה, לחיצה חוזרת
--    בודקת בפריטים שנשלחו לפני ששולחת שוב. send_error: למה השליחה האחרונה נכשלה (טיוטה עם שגיאה).
alter table mail_proposals add column if not exists send_started_at timestamptz;
alter table mail_proposals add column if not exists send_error text not null default '';

-- הצעות שנתקעו ב'sending' לפני התיקון: חוזרות לטיוטה, עם סימון שהיה ניסיון (לחיצה חוזרת תבדוק ולא תשלח פעמיים)
update mail_proposals
set status = 'pending', send_started_at = coalesce(send_started_at, now()),
    send_error = 'ייתכן שהתשובה כבר נשלחה. לחיצה על אישור תבדוק בפריטים שנשלחו ולא תשלח שוב'
where status = 'sending';
