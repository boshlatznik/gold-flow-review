-- עלות לכל מפעל (הבעלים 9.12.2026: "צריך גם שכל העלויות יהיו מדידות לכל לקוח (VERCEL / NEON / GIT)"). תוספת בלבד.
--   • plant_usage_daily: מה שכל מפעל צרך ביום (שעון ישראל), לפי מדד. plant_id '' — פלטפורמה / לא ידוע (cron, כניסה, מפתחות בוט).
--     נכתב בצבירה מהזיכרון של כל מופע (lib/metering.server.ts, פעם בחצי דקה לכל היותר), לא בכל בקשה. מדדים: requests, fn_ms, db_queries,
--     db_ms, ai_calls, ai_in_tokens, ai_out_tokens, mails, blob_put_bytes; db_bytes — תמונת נפח (מחליפה, לא מצטברת), נכתבת בלחיצה.
--   • platform_unit_prices: מחיר ליחידה לכל מדד (price ל־per יחידות, במטבע currency). מחירי מחירון ציבוריים כנקודת התחלה בלבד —
--     בעל הפלטפורמה מתקן במסך. אין מחירים בקוד.
--   • provider_usage_imports: סכום החשבון האמיתי מספק (Vercel / Neon / GitHub) לחודש, כשיש מפתח בהגדרות (לא נשמר כאן) — המסך מחלק
--     אותו בין המפעלים לפי החלק של כל אחד במדידה.
create table if not exists plant_usage_daily (
  plant_id text not null default '',
  day date not null,
  metric text not null,
  qty numeric not null default 0,
  updated_at timestamptz not null default now(),
  primary key (plant_id, day, metric)
);
create index if not exists plant_usage_daily_day_idx on plant_usage_daily (day);

create table if not exists platform_unit_prices (
  metric text primary key,
  provider text not null,
  price numeric not null default 0 check (price >= 0),
  per numeric not null default 1 check (per > 0),
  currency text not null default 'USD',
  note text not null default '',
  sort integer not null default 0,
  updated_by text not null default '',
  updated_at timestamptz not null default now()
);

insert into platform_unit_prices (metric, provider, price, per, note, sort) values
  ('requests', 'vercel', 0.60, 1000000, 'Vercel function invocations (list price, per 1M)', 10),
  ('fn_ms', 'vercel', 0.128, 3600000, 'Vercel function time, wall clock (list Active CPU price, per hour)', 20),
  ('db_ms', 'neon', 0.14, 3600000, 'Neon compute (query time as a share of CU-hours, per hour)', 30),
  ('db_bytes', 'neon', 0.35, 1000000000, 'Neon storage (per GB-month)', 40),
  ('blob_put_bytes', 'vercel', 0.023, 1000000000, 'Vercel Blob storage written (per GB-month)', 50),
  ('ai_in_tokens', 'ai', 3.00, 1000000, 'AI input tokens (blended, per 1M)', 60),
  ('ai_out_tokens', 'ai', 15.00, 1000000, 'AI output tokens (blended, per 1M)', 70),
  ('mails', 'mail', 0, 1, 'Mail sent from the plant mailbox (Gmail: no per-mail cost)', 80),
  ('wa_messages', 'whatsapp', 0, 1, 'WhatsApp messages sent by the relay (own number: no per-message cost)', 90),
  ('ci_minutes', 'github', 0.008, 1, 'GitHub Actions minutes (Linux, per minute) — shared CI is platform overhead', 100)
on conflict (metric) do nothing;

create table if not exists provider_usage_imports (
  provider text not null,
  month text not null,
  total numeric not null default 0,
  currency text not null default 'USD',
  detail jsonb not null default '{}'::jsonb,
  imported_by text not null default '',
  imported_at timestamptz not null default now(),
  primary key (provider, month)
);

-- הטבלה החדשה עם plant_id מוגנת כמו כל השאר (מיגרציה 0360)
select gf_protect_plant_tables();
