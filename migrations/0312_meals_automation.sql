-- אוטומציית ארוחות הצהריים בתוך GOLD FLOW (הבעלים 26.11.2026 10:47: "ביצוע קוד שיעשה בדיוק את כל מה שאתה עושה"; מפרט claude-meals-automation-spec.md).
-- במקום שגרות בוט הארוחות: התור לוואטסאפ, מצב היום, מניעת כפילות, שאלה פתוחה למסעדה, אינדקס כתב היד ודמי המשלוח — כאן, במסד.
-- מה שהבוט אסף ואין באתר (דמי משלוח, אינדקס כתב היד) נכנס בייבוא חד־פעמי מניהול → ארוחות, מסומן source = 'import', ולא נדרס.
-- המיגרציה לא נוגעת בשום שורה קיימת של הארוחות (הזמנות, תפריט, sent, פקסים).
-- תוספת בלבד: טבלאות חדשות, בלי שינוי בטבלאות הארוחות הקיימות. כבוי כברירת מחדל (enabled false) ובמצב בדיקה (dry_run true).
-- Down: drop table meal_delivery_fees, meal_handwriting, meal_pending_questions, meal_wa_messages, meal_wa_jobs, meal_auto_actions, meal_auto_days, meal_auto_settings;

-- הגדרות לכל מפעל. מזהי הקבוצות הם ברירת מחדל מהמפרט (לא סוד), ונערכים בניהול → ארוחות. הצ׳אט הפרטי של הבעלים — לא בקוד, רק כאן
create table if not exists meal_auto_settings (
  plant_id text primary key references plants(id) on delete cascade,
  enabled boolean not null default false,
  dry_run boolean not null default true,
  restaurant_chat text not null default '120363900000000002@g.us',
  team_chat text not null default '972580000001-1500000001@g.us',
  photo_sender text not null default '972580000002',
  owner_chat text not null default '',
  owner_email text not null default '',
  relay_seen_at timestamptz,
  updated_at timestamptz not null default now()
);

-- יום אוטומציה אחד לכל מפעל ותאריך (שעון ישראל)
create table if not exists meal_auto_days (
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  cutoff_minute integer,
  photo_msg_id text not null default '',
  photo_ref text not null default '',
  menu_posted_at timestamptz,
  order_sent_at timestamptz,
  sent_snapshot jsonb,
  fax_status text not null default '',
  fax_checked_at timestamptz,
  changes_checked_at timestamptz,
  error text not null default '',
  updated_at timestamptz not null default now(),
  primary key (plant_id, day)
);

-- מניעת כפילות: כל פעולה חיצונית (הודעה, פקס, מייל, התראה) נרשמת פעם אחת לפני שהיא יוצאת. ref = יום או חודש
create table if not exists meal_auto_actions (
  plant_id text not null references plants(id) on delete cascade,
  ref text not null,
  action text not null,
  at timestamptz not null default now(),
  detail text not null default '',
  primary key (plant_id, ref, action)
);

-- תור לוואטסאפ: השרת כותב, ה־worker ליד סשן WhatsApp Web שואב ומריץ, ומחזיר תוצאה. השרת הוא מקור האמת
create table if not exists meal_wa_jobs (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null check (kind in ('read', 'send_text', 'send_file')),
  chat text not null,
  body text not null default '',
  file_kind text not null default '',
  file_ref text not null default '',
  idem text not null,
  status text not null default 'pending' check (status in ('pending', 'taken', 'done', 'failed')),
  dry_run boolean not null default true,
  attempts integer not null default 0,
  wa_message_id text not null default '',
  error text not null default '',
  created_at timestamptz not null default now(),
  taken_at timestamptz,
  done_at timestamptz,
  unique (plant_id, idem)
);
create index if not exists meal_wa_jobs_pending on meal_wa_jobs (status, created_at) where status in ('pending', 'taken');

-- הודעות שה־worker קרא מהקבוצות (בלי סימון נקרא). תמונה — הפניה ל־Blob, אף פעם לא בתוך המסד
create table if not exists meal_wa_messages (
  plant_id text not null references plants(id) on delete cascade,
  chat text not null,
  msg_id text not null,
  from_me boolean not null default false,
  sender text not null default '',
  sender_name text not null default '',
  kind text not null default 'text',
  body text not null default '',
  at timestamptz,
  media_ref text not null default '',
  handled text not null default '',
  seen_at timestamptz not null default now(),
  primary key (plant_id, chat, msg_id)
);

-- שורה בתפריט שלא נקראה: שאלה אחת פתוחה ליום, עם התמונה המסומנת ותזכורות
create table if not exists meal_pending_questions (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  category text not null default '',
  before_dish text not null default '',
  after_dish text not null default '',
  mark jsonb,
  photo_ref text not null default '',
  asked_at timestamptz,
  last_reminder_at timestamptz,
  answer text not null default '',
  status text not null default 'open' check (status in ('open', 'answered', 'expired')),
  answered_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists meal_pending_questions_day on meal_pending_questions (plant_id, day);

-- אינדקס כתב היד של המסעדה: מנה, הצורות שבהן היא נכתבת, ההקשר בדף. מתעדכן אחרי כל תשובה
create table if not exists meal_handwriting (
  plant_id text not null references plants(id) on delete cascade,
  dish text not null,
  category text not null default '',
  variants jsonb not null default '[]'::jsonb,
  context text not null default '',
  seen integer not null default 0,
  notes text not null default '',
  -- seed = מהמפרט; answer = תשובת המסעדה; import = יובא מקובץ הבוט
  source text not null default 'seed' check (source in ('seed', 'answer', 'import')),
  imported_at timestamptz,
  updated_at timestamptz not null default now(),
  primary key (plant_id, dish)
);

-- דמי משלוח ליום: 10 ₪ כשיש הזמנה ופחות מ־10 מנות, אחרת 0. מתעדכן מהתמונה האחרונה של ההזמנה (גם שינוי מאוחר)
create table if not exists meal_delivery_fees (
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  portions integer not null default 0,
  fee_nis integer not null default 0,
  -- auto = האוטומציה רשמה; import = יובא מקובץ הבוט (ניהול → ארוחות). שורה מיובאת לא נדרסת אף פעם
  source text not null default 'auto' check (source in ('auto', 'import')),
  imported_at timestamptz,
  imported_by text not null default '',
  updated_at timestamptz not null default now(),
  primary key (plant_id, day)
);
