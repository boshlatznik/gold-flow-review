-- אורח בארוחת הצהריים (בעלים 15.11.2026: "כפתור להוספת אורח - שמו, ואישור ע"י"). רק מוסיף.
-- הזמנת אורח: user_id = 'guest:<מזהה>', user_name = שם האורח, approved_by = מי אישר. בהזמנת עובד approved_by ריק
alter table meal_orders add column if not exists approved_by text not null default '';
