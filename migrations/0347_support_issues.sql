-- פניות תמיכה של מפעל לקוח (הבעלים 9.12.2026: "אם משהו לא תקין, אני רוצה אפשרות חיבור לסוכן AI, אני רוצה מייל אוטומטי אלי, אם כל תקלה
-- וכל דבר שצריך לפתור עבור הלקוח"). רק הוספה: שלוש טבלאות חדשות, ועמודת edition כמו ב־0343 (if not exists — אחרי 0343 לא עושה כלום).
--
-- support_issues: פנייה אחת לתקלה. נוצרת לבד (תקלת שרת, מסך "משהו השתבש", שלב באשף שנכשל, קליטה עם הרבה שגיאות, שרת שחובר ולא
--   אמר hello, פקע בלי תחנה הבאה, הדפסת שלט שנכשלה) או ביד ("פתיחת פנייה" בחלונית העזרה). רק למפעל שה־edition שלו אינו 'internal'.
--   plant_id ריק — משתמש באשף /start לפני שהמפעל נוצר. dedupe_key: אותה תקלה באותו מפעל באותה שעה — שורה אחת (occurrences עולה).
--   what / context / conversation — אחרי ניקוי (rules/support.ts redact): בלי טלפון, מייל, ת"ז, מחיר, כתובת.
--   mailed_at — המייל לבעל הפלטפורמה יצא (חמור: מיד; רגיל: אחת לרבע שעה למפעל).
-- support_issue_messages: השיחה בפנייה — הלקוח, העוזר, בעל הפלטפורמה.
-- support_sent_log: מה בדיוק יצא החוצה (ai — אל ספק ה־AI, mail — המייל), אחרי ניקוי. בלי כתובת מייל של נמען.
alter table plants add column if not exists edition text not null default 'internal';

create table if not exists support_issues (
  id text primary key,
  plant_id text references plants(id) on delete cascade,
  user_id text not null default '',
  user_name text not null default '',
  lang text not null default 'he',
  kind text not null,
  source text not null default 'auto' check (source in ('auto', 'user')),
  screen text not null default '',
  step text not null default '',
  what text not null default '',
  error_id text not null default '',
  context jsonb not null default '{}'::jsonb,
  conversation jsonb not null default '[]'::jsonb,
  ai_summary text not null default '',
  severity text not null default 'normal' check (severity in ('high', 'normal')),
  status text not null default 'open' check (status in ('open', 'answered', 'resolved')),
  dedupe_key text not null unique,
  occurrences integer not null default 1,
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  mailed_at timestamptz,
  answer text not null default '',
  answered_at timestamptz,
  answered_by text not null default '',
  answer_seen_at timestamptz,
  resolved_at timestamptz,
  resolved_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists support_issues_status_idx on support_issues (status, last_at desc);
create index if not exists support_issues_plant_idx on support_issues (plant_id, last_at desc);
create index if not exists support_issues_user_idx on support_issues (user_id, last_at desc);
create index if not exists support_issues_unmailed_idx on support_issues (first_at) where mailed_at is null;

create table if not exists support_issue_messages (
  id bigserial primary key,
  issue_id text not null references support_issues(id) on delete cascade,
  author text not null check (author in ('customer', 'assistant', 'platform', 'system')),
  body text not null,
  by_name text not null default '',
  at timestamptz not null default now()
);
create index if not exists support_issue_messages_issue_idx on support_issue_messages (issue_id, id);

create table if not exists support_sent_log (
  id bigserial primary key,
  channel text not null check (channel in ('ai', 'mail')),
  plant_id text,
  user_id text not null default '',
  issue_ids text[] not null default '{}',
  kind text not null default '',
  model text not null default '',
  payload text not null default '',
  at timestamptz not null default now()
);
create index if not exists support_sent_log_channel_idx on support_sent_log (channel, at desc);
create index if not exists support_sent_log_plant_idx on support_sent_log (plant_id, at desc);
