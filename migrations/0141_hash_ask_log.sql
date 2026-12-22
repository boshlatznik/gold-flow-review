-- יומן הבקשות החופשיות (בעלים 1.11.2026: "תבדוק את כל הבקשות ותלמד"): עד עכשיו הנוסח לא נשמר בשום מקום, ולא היה על מה לעבור.
-- הנוסח, המסלול, הזמנים ומה קרה. בלי תוצאות מחשבשבת. הנוסח כולל שמות לקוחות: רק כאן, לא בלוגים. הבעלים בלבד קורא.
create table if not exists hash_ask_log (
  id bigint generated always as identity primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text,
  user_name text not null default '',
  asked text not null,
  source text not null default 'typed',
  via text not null,
  outcome text not null,
  detail text not null default '',
  ms integer not null default 0,
  ai_ms integer,
  gateway_ms integer,
  backup_ms integer,
  created_at timestamptz not null default now()
);
create index if not exists hash_ask_log_recent on hash_ask_log (plant_id, created_at desc);
