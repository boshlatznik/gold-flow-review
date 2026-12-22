-- תיאום עם הלקוח לפני משלוח (בעלים 10.11: "התראה ללקוח שהעבודה שלו הסתיימה, ותיאום, מאשר הגעה / כתובת / איש קשר / טלפון / ובין שעות. הכל נכנס לאישור התכנון").
-- קישור אחד לכל תחנה ביום (פקע או תעודה), במסד רק ה־hash. תשובה אפשר לשנות עד סוף היום המתוכנן.
create table if not exists stop_confirmations (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  ref_kind text not null,
  ref_id text not null,
  day date not null,
  customer text not null default '',
  label text not null default '',
  token_hash text not null unique,
  expires_at timestamptz not null,
  sent_via text not null default '',
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  answer text not null default '',
  answered_at timestamptz,
  address text not null default '',
  contact text not null default '',
  phone text not null default '',
  from_minute integer,
  to_minute integer,
  note text not null default '',
  revoked_at timestamptz
);
create unique index if not exists stop_confirmations_active_idx on stop_confirmations (plant_id, ref_kind, ref_id, day) where revoked_at is null;
