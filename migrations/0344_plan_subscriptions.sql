-- שלוש חבילות בלבד (הבעלים 9.12: "חבילות עד 10 עד 25 עד 50"); מפעל מעל 50 — שורה מותאמת שבעל הפלטפורמה יוצר ב־/platform/plants. פיילוט = החבילה הקטנה.
-- חבילות ומנוי למפעל (הבעלים 8.12: מפעלים נוספים עובדים על GOLD FLOW; D-7: מנוי אחד למפעל, מחיר לפי מספר משתמשים; D-8: חבילות לפי
-- טווחי משתמשים; D-5: ספק תשלומים עוד לא ידוע — ההפעלה ידנית, על ידי בעל הפלטפורמה). תוספת בלבד.
--   • plan_packages: החבילות. max_users ריק = ללא הגבלה. המחיר הוא טקסט חופשי שהבעלים ממלא (price_note) — אין מחירים בקוד.
--   • plant_subscriptions: שורה למפעל שהוחלט עליו. אין שורה = פיילוט שנפתח עם המפעל (billing_settings.pilot_days).
--   • plant_subscription_log: כל שינוי מנוי, עם סיבה ומי עשה.
--   • billing_settings: שורה אחת — אורך הפיילוט בימים (30).
-- העמודה plants.edition היא של מיגרציה 0343 (בונה A): כאן לא נוספת. הקוד קורא אותה אם יש; חסרה = 'internal'.
create table if not exists plan_packages (
  id text primary key,
  name text not null,
  max_users integer check (max_users is null or max_users > 0),
  price_note text not null default '',
  active boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);

insert into plan_packages (id, name, max_users, sort) values
  ('up_to_10', 'עד 10 משתמשים', 10, 10),
  ('up_to_25', 'עד 25 משתמשים', 25, 20),
  ('up_to_50', 'עד 50 משתמשים', 50, 30)
on conflict (id) do nothing;

create table if not exists plant_subscriptions (
  plant_id text primary key references plants(id) on delete cascade,
  package_id text references plan_packages(id),
  status text not null default 'pilot' check (status in ('pilot', 'active', 'suspended')),
  pilot_ends_at timestamptz,
  activated_by text,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists plant_subscription_log (
  id bigserial primary key,
  plant_id text not null references plants(id) on delete cascade,
  action text not null,
  package_from text,
  package_to text,
  status_from text,
  status_to text,
  reason text not null default '',
  by_user text not null default '',
  by_name text not null default '',
  at timestamptz not null default now()
);
create index if not exists plant_subscription_log_plant_idx on plant_subscription_log (plant_id, at desc);

create table if not exists billing_settings (
  id integer primary key default 1 check (id = 1),
  pilot_days integer not null default 30 check (pilot_days > 0)
);
insert into billing_settings (id, pilot_days) values (1, 30) on conflict (id) do nothing;
