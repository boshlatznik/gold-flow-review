-- אריזת ה־DOT מההיסטוריה: כשבפקעות הקודמות יש הוראות אריזה שונות לאותו DOT — לא בוחרים לבד, אלא שאלה פתוחה
-- (JSON) במחסן המבלטים: איזו אריזה היא ברירת המחדל, ואילו פקעות היו "רק לפקע זו".
alter table dies add column if not exists pack_question text;
-- ברירת מחדל שהושלמה לבד מההיסטוריה (לא החלטה של אדם) — נבדקת שוב מול ההיסטוריה; החלטה של אדם לא נדרסת
alter table dies add column if not exists pack_auto boolean not null default false;
-- מה שהושלם עד עכשיו לא נשאל — נבדק שוב
update dies set pack_auto = true where pack_carton <> '' or pack_per_carton <> '';
