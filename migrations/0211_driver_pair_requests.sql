-- חיבור טלפון מכיוון הטלפון (בעלים 16.11: "תאפשר חיבור למערכת מכיוון הטלפון במקום מתוך האתר", בחר "בקשה שמחכה לאישור").
-- הטלפון שולח בקשה עם שם המשאית, מנהל מאשר בניהול → משאיות, והטלפון מקבל את המפתח לבד. במסד רק ה־hash של הסוד של הטלפון.
-- לבקשה אין מפעל עד האישור: היא מוצגת למנהלים של מפעל אמיתי בלבד (לא מפעל ניסיון), והמפעל של המאשר נקבע באישור.
create table if not exists driver_pair_requests (
  id text primary key,
  secret_hash text not null unique,
  name text not null,
  phone_model text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  plant_id text references plants(id) on delete cascade,
  device_id text references driver_devices(id) on delete cascade,
  decided_at timestamptz,
  decided_by_name text not null default '',
  rejected boolean not null default false,
  claimed_at timestamptz,
  task_raised boolean not null default false
);
create index if not exists driver_pair_requests_open_idx on driver_pair_requests (expires_at) where decided_at is null;
