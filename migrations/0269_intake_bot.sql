-- בוט הקליטה (מנהל הפיתוח של קליטת ההזמנות, 22.11.2026): מפתח לקריאה בלבד ל־GET /api/intake-health — מצב משיכת המייל ובדיקת התור
-- בלי לסגור (dry run). מפתח אחד למפעל, נוצר על ידי הבעלים, מוצג פעם אחת, נשמר רק ה־sha256 (כמו logistics_bot). מוסיף בלבד.
create table if not exists intake_bot (
  plant_id text primary key references plants(id) on delete cascade,
  key_hash text not null default '',
  key_at timestamptz,
  seen_at timestamptz,
  revoked_at timestamptz,
  created_by_name text not null default ''
);
