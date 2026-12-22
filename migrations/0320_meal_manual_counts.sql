-- ספירת ארוחות ידנית לתחילת חודש (הבעלים 30.11: "שני הדוחות האלה זה הפורמט לשליחה בסוף כל חודש"): בנובמבר 2026 ימי 1–11.11 נספרו בקובץ
-- שהוזן ידנית, לפני שהמערכת התחילה לרשום הזמנות. הדוח החודשי (שני קובצי PDF) מחבר אותם לספירת המערכת, ולא סופר פעמיים יום שבקובץ.
-- נכנס רק דרך הייבוא בניהול → ארוחות → אוטומציה (בדיקה, ואז כתיבה). שורה קיימת לא נדרסת.
-- תוספתי בלבד. Down (ידני): drop table meal_manual_counts;
set local lock_timeout = '5s';

create table if not exists meal_manual_counts (
  plant_id text not null references plants(id) on delete cascade,
  month text not null check (month ~ '^[0-9]{4}-[0-9]{2}$'),
  name text not null,
  meals integer not null check (meals >= 0),
  from_day date not null,
  to_day date not null,
  imported_at timestamptz not null default now(),
  imported_by text not null default '',
  primary key (plant_id, month, name),
  check (from_day <= to_day)
);
