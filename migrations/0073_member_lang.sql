-- שפת מסכי העובד (בחירת תחנה וכל מה שבתוך התחנה), נשמרת למשתמש: he / en / th / hi. מסכי מנהל — עברית
alter table members add column if not exists lang text not null default 'he';
