-- ארוחה שנוספה אחרי סגירה (הוראת CTO 2.12.2026): ארוחה שכבר הוגשה ונאכלה, נרשמת אחרי שעת הסגירה / ליום שעבר.
-- נספרת ביום ובדוחות החודשיים, ולא יוצאת למסעדה (לא PDF, לא פקס, לא וואטסאפ). רק מוסיף.
-- שורה כזו היא שורה רגילה ב־meal_orders: user_id = 'late:<מזהה>', late = true, late_for = העובד מהרשימה (ריק = שם חופשי),
-- approved_by = מי הוסיף, created_at = מתי. ביטול מוחק את השורה, וכל הוספה / ביטול נרשמים ב־meal_late_log.
alter table meal_orders add column if not exists late boolean not null default false;
alter table meal_orders add column if not exists late_for text not null default '';

create table if not exists meal_late_log (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  line_id text not null,
  action text not null check (action in ('add', 'undo')),
  employee_user_id text not null default '',
  name text not null default '',
  note text not null default '',
  by_user_id text not null default '',
  by_name text not null default '',
  at timestamptz not null default now()
);
create index if not exists meal_late_log_day_idx on meal_late_log (plant_id, day, at);
