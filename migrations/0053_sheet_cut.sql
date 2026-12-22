-- חיתוך הגיליון: הגיליון המודפס נחתך ל־N חלקים לפני ההמשך (למשל 20 יחידות, חיתוך ל־2 → 40 מקומות).
-- הכמויות נשארות ב"מקומות בגיליון" (sheet_ups / per_sheet = יחידות × חיתוך); החיתוך נשמר לתצוגה ולעריכה
alter table work_orders add column if not exists sheet_cut integer not null default 1;
