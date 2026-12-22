-- שלט משטח מודולרי (בעלים 15.11, 192891/1/1: "גם את שורת הלקוח והזמנת הלקוח — השלט יהיה מודולרי, כל פרמטר אפשר להסיר ב v").
-- מה לא מודפס על השלטים של ההזמנה: רשימה מופרדת בפסיקים (customer, orderNo, itemCode, description, lot). ריק = הכל.
alter table orders add column if not exists sign_hide text not null default '';
