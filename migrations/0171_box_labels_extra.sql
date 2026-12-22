-- מדבקות נוספות מהשאילתא (בעלים 3.11: "צריך גם לאפשר הדפסת מדבקות נוספות"): נרשמות כדי שהקוד על המדבקה יימצא, אבל הן לא דיווח: לא נספרות במה שיצא במיכלים ולא בפירוט הקרטונים בסריקה.
alter table box_labels add column if not exists extra boolean not null default false;
-- כרטיס פקע ושחזור שלט מחפשים גם לפי הפקע שנוצרה מהמשטח (dest_wo_id), בכל טעינה
create index if not exists pallets_dest_idx on pallets (dest_wo_id);
