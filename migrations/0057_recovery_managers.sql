-- מנהלים שמקבלים בקשות שחזור סיסמה (מסך הכניסה ← "שכחתי סיסמה"). ברירת המחדל: user3@example.com
alter table members add column if not exists gets_recovery boolean not null default false;
update members set gets_recovery = true
where role = 'manager' and user_id in (select id from "user" where lower(email) = 'user3@example.com');
