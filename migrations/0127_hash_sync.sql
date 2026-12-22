-- קליטה אוטומטית לחשבשבת (בעלים 30.10.2026: "אני מעוניין במערכת אוטומטית - ללא לחיצה על הייבוא", "APPROVED"):
-- החיבור של הסקריפט בשרת חשבשבת (MAIN_SERVER). המפתח עצמו לא נשמר — רק ה־SHA-256 שלו. מצב: off (כבוי), dry (בונה קבצים
-- לבדיקה, לא מסמן ולא שומר כלום), live (קולט).
create table if not exists hash_sync (
  plant_id text primary key references plants(id) on delete cascade,
  token_hash text not null unique,
  mode text not null default 'dry',
  computer text not null default '',
  last_seen timestamptz,
  last_error text not null default '',
  last_report text not null default '{}',
  created_at timestamptz not null default now()
);

-- מה קרה לתעודה בחשבשבת: '' (לא נשלחה אוטומטית) · sent (הקובץ נמסר לשרת) · imported (נקלטה — מזהה המסמך וסוגו) · failed
alter table deliveries add column if not exists hash_status text not null default '';
alter table deliveries add column if not exists hash_doc_id integer;
alter table deliveries add column if not exists hash_doc_type integer;
alter table deliveries add column if not exists hash_error text not null default '';
alter table deliveries add column if not exists hash_imported_at timestamptz;
