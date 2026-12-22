-- קיצורים בדף הבית לכל מנהל (בעלים 16.11.2026: "כל מנהל יוכל לבחור קיצורים לדף הבית").
-- שורה למשתמש במפעל: רשימת המזהים לפי הסדר (rules/home-shortcuts.ts SHORTCUTS). אין שורה = ברירת המחדל לפי התפקיד.
create table if not exists home_shortcuts (
  plant_id text not null,
  user_id text not null,
  ids jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (plant_id, user_id)
);
