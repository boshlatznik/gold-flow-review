-- משתמשי עבר: עובדים שהיו ואינם. טבלה נעולה ואינפורמטיבית בלבד — לא מנהלים אותה ולא בוחרים ממנה.
-- היא שומרת רק את השם, כדי שבהיסטוריה (פתיחת פקע, מפעיל בתחנה, תנועות) עדיין יופיע מי זה היה.
--   source: 'legacy' — משתמש מהמערכת הישנה שכבר לא עובד; 'removed' — עובד שהוסר במערכת החדשה.
--   כל עובד שמוסר (גם בעתיד) נכנס לכאן.
create table if not exists past_users (
  user_id text primary key,
  plant_id text not null,
  display_name text not null,
  username text not null default '',
  source text not null,
  left_at timestamptz not null default now()
);
create index if not exists past_users_plant_idx on past_users (plant_id);

-- נעילה: אפשר רק להוסיף. עדכון ומחיקה נחסמים, חוץ מפעולת תחזוקה מפורשת (מחיקת מפעל שלם)
-- שמסמנת את עצמה ב־set local nativ.past_users_unlock = 'on'.
create or replace function past_users_locked() returns trigger language plpgsql as $$
begin
  if coalesce(current_setting('nativ.past_users_unlock', true), '') = 'on' then
    return coalesce(new, old);
  end if;
  raise exception 'past_users is locked: rows can only be added';
end $$;
drop trigger if exists past_users_locked on past_users;
create trigger past_users_locked before update or delete on past_users
  for each row execute function past_users_locked();

-- שמות לתצוגת היסטוריה: עובדים פעילים + משתמשי עבר. רשימות בחירה ממשיכות לקרוא רק מ־members.
create or replace view people_names as
  select user_id, plant_id, display_name, true as active from members
  union all
  select user_id, plant_id, display_name, false as active from past_users;
