-- הזמנת ארוחות צהריים לעובדים (בעלים 11.11.2026). רק מוסיף: שום טבלה קיימת לא משתנה מלבד עמודה אחת ב־members.

-- מי מזמין אוכל במפעל. ברירת המחדל: לא מזמין (בעלים: "ברירת מחדל זה לא מזמין")
alter table members add column if not exists meals boolean not null default false;

-- קטגוריות התפריט וכמה בוחרים מכל אחת (בשר 1, תוספות 2, סלט 1). max_picks 0 = בלי הגבלה
create table if not exists meal_categories (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  name text not null,
  max_picks integer not null default 1,
  sort integer not null default 0
);
create index if not exists meal_categories_plant_idx on meal_categories (plant_id, sort);

-- המנות. off_day = "לא זמינה היום": תאריך, כך שהסימון יורד מעצמו למחרת
create table if not exists meal_menu_items (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  category_id text not null references meal_categories(id) on delete cascade,
  name text not null,
  sort integer not null default 0,
  off_day date
);
create index if not exists meal_menu_items_plant_idx on meal_menu_items (plant_id, category_id, sort);

-- הזמנה אחת לעובד ליום. items = [{ id, name, category }] כפי שהיו ברגע ההזמנה: מנה שהוסרה מהתפריט נשארת בהיסטוריה.
-- user_id בלי מפתח זר: עובד שנמחק נשאר בדוח החודשי (user_name)
create table if not exists meal_orders (
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null,
  day date not null,
  user_name text not null default '',
  items jsonb not null default '[]'::jsonb,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by text not null default '',
  primary key (plant_id, user_id, day)
);
create index if not exists meal_orders_day_idx on meal_orders (plant_id, day);

-- שעת הסגירה להזמנות, בדקות מתחילת היום לפי שעון ישראל (600 = 10:00)
create table if not exists meal_settings (
  plant_id text primary key references plants(id) on delete cascade,
  cutoff_minute integer not null default 600,
  -- מתי ומאיפה התפריט הוחלף לאחרונה: 'bot' (בוט הוואטסאפ) או 'manual' (ניהול → ארוחות)
  menu_day date,
  menu_source text not null default '',
  menu_at timestamptz,
  -- בוט הוואטסאפ: רק ה־sha256 של המפתח נשמר; המפתח עצמו מוצג פעם אחת
  bot_key_hash text not null default '',
  bot_key_at timestamptz,
  bot_seen_at timestamptz
);

-- מה הבוט כבר שלח (הזמנה של יום לקבוצה, דוח חודש במייל), כדי שלא ישלח פעמיים
create table if not exists meal_bot_sent (
  plant_id text not null references plants(id) on delete cascade,
  kind text not null,
  ref text not null,
  sent_at timestamptz not null default now(),
  primary key (plant_id, kind, ref)
);
