set local lock_timeout = '5s';
-- 0304_stock_build.sql — מחסן סופרמרקט: ייצור למלאי בלי הזמנת לקוח (הבעלים, 24.11: "חלק מהסופרמרקט הוא ייצור למלאי ללא מספר הזמנה ולאחר מכן מקבלים
-- הזמנה ומספקים על מספר ההזמנה מהמלאי"). תוספתי בלבד, בלי update ובלי drop: כל השורות הקיימות נשארות 'order'.
-- עמודה עם ברירת מחדל קבועה: בלי שכתוב הטבלה (PG 11+). אין מילוי לאחור.
-- Down (ידני): alter table stock_calloffs drop column order_no, drop column order_id; alter table orders drop column from_stock_qty, drop column kind;

-- 1) סוג שורה: 'order' = הזמנת לקוח (כמו היום). 'stock_build' = הזמנה פנימית לייצור למלאי, בלי מספר הזמנה של לקוח; מקושרת ל־stock_programs לפי לקוח+מק״ט.
--    שורה אמיתית ב־orders (ולא פקע בלי הזמנה): כל החיבורים לפי order_id, הרצפה, הגאנט והדוחות ממשיכים לעבוד.
alter table orders add column if not exists kind text not null default 'order';
-- הבדיקה: NOT VALID (בלי סריקה תחת נעילה) ואז VALIDATE (נעילה קלה, בלי שכתוב הטבלה). חוזר בבטחה
do $$ begin
  alter table orders add constraint orders_kind_chk check (kind in ('order', 'stock_build')) not valid;
exception when duplicate_object then null; end $$;
alter table orders validate constraint orders_kind_chk;
create index if not exists orders_stock_build_idx on orders (plant_id, customer, item_code) where kind = 'stock_build';

-- 2) הזמנת לקוח שסופקה (חלקית / כולה) מהמלאי: כמה ממנה כוסה במשיכה. היתרה בלבד נשארת לייצור רגיל
alter table orders add column if not exists from_stock_qty integer not null default 0;

-- 3) משיכה שנפתחה מהזמנת לקוח: איזו הזמנה ואיזה מספר הזמנה עולה בתעודה ובחשבשבת (אף פעם לא של הזמנת המלאי)
alter table stock_calloffs add column if not exists order_id text references orders(id) on delete set null;
alter table stock_calloffs add column if not exists order_no text not null default '';
create index if not exists stock_calloffs_order_idx on stock_calloffs (order_id) where order_id is not null;
