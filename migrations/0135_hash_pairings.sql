-- חיבור שרת חשבשבת בלי להעתיק מפתח (בעלים 1.11.2026: "אתה תריץ כמו תמיד - יש אישור"): ההתקנה בשרת מבקשת חיבור ומציגה
-- קוד; הבעלים מאשר ב־GOLD FLOW (חשבשבת ← חיבור שרת). רק אחרי האישור, בפנייה הבאה של השרת עם הסוד שלו (nonce), נוצר מפתח
-- nhs_… ונמסר לו פעם אחת. המפתח לא נשמר בשום מקום — רק ה־SHA-256 שלו ב־hash_sync, כמו מפתח שנוצר ידנית.
create table if not exists hash_pairings (
  id text primary key,
  code text not null,
  nonce_hash text not null unique,
  computer text not null default '',
  plant_id text references plants(id) on delete cascade,
  approved_by text,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  approved_at timestamptz,
  consumed_at timestamptz
);
create index if not exists hash_pairings_code on hash_pairings (code);
