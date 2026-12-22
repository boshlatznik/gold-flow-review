-- חומרי עזר לתחנה: רשימה נפרדת לכל תחנה (שם + צילום מהפעם הראשונה), ובקשות שנשלחות במייל.
-- נרשם רק מתי נשלח (sent_at) — בלי סטטוס הזמנה, בלי קבלה ובלי מלאי. מייל שלא יצא: sent_at ריק והשגיאה (אפשר לשלוח שוב).
create table if not exists station_materials (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  center_id text not null,
  name text not null,
  -- הצילום (JPEG מוקטן, data URL) — מצורף לכל בקשה של החומר
  photo text not null default '',
  created_by text,
  created_by_name text not null default '',
  created_at timestamptz not null default now()
);
create unique index if not exists station_materials_name_idx on station_materials (plant_id, center_id, lower(name));

create table if not exists material_requests (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  center_id text not null,
  material_id text not null references station_materials(id) on delete cascade,
  qty numeric not null,
  requested_by text,
  requested_by_name text not null default '',
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  error text not null default ''
);
create index if not exists material_requests_center_idx on material_requests (plant_id, center_id, created_at desc);
