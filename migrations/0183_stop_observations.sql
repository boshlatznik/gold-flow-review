-- הערכת זמנים שמשתפרת (בעלים 10.11): לכל תחנה שנחתמה בסידור מאושר, כמה זמן עמדו אצל הלקוח וכמה לקחה הנסיעה, מול התכנון.
-- שורה אחת לתחנה, לפי התעודה הראשונה בה. minutes ריק: התחנה נבדקה ולא היה ממה ללמוד (אין נקודות מסביב לחתימה).
create table if not exists stop_observations (
  delivery_id text primary key references deliveries(id) on delete cascade,
  plant_id text not null references plants(id) on delete cascade,
  device_id text,
  day date not null,
  place text not null,
  pallets integer not null default 0,
  minutes integer,
  planned_eta timestamptz,
  arrived_at timestamptz,
  left_at timestamptz,
  leg_planned integer,
  leg_actual integer,
  created_at timestamptz not null default now()
);
create index if not exists stop_observations_plant_day_idx on stop_observations (plant_id, day);
