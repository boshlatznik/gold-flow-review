-- כניסת עובד עם שם משתמש וסיסמה, בלי אימייל.
--   members.username: שם המשתמש של העובד (אותיות קטנות). ריק אצל מנהל ואצל עובד שנכנס עם אימייל.
--   ייחודי בכל המערכת (מסך הכניסה לא שואל באיזה מפעל), בלי תלות באותיות גדולות/קטנות.
alter table members add column if not exists username text;
create unique index if not exists members_username_key on members (lower(username)) where username is not null and username <> '';
