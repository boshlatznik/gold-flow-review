-- "לא מזמין היום" (בעלים 12.11.2026: "אופציה להעיף את ההודעה עבור מישהו שלא מעוניין להזמין").
-- שורה ליום: הפס נעלם לעובד, והוא לא נספר ב"עוד לא הזמינו". הזמנה באותו יום מוחקת את השורה. רק מוסיף
create table if not exists meal_skips (
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null,
  day date not null,
  created_at timestamptz not null default now(),
  primary key (plant_id, user_id, day)
);
