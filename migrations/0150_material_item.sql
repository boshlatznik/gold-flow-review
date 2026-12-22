-- בקשת חומר עזר ← הפריט בחשבשבת (בעלים 3.11.2026: "המייל יחד עם מק"ט ויחד עם רכש אחרון", "תנעל אינדקס שיצליח לפענח ולהביא תשובה מהירה"):
-- station_materials.label — מה שנקרא מהתווית, פעם אחת לחומר · material_requests.hash_item — מה נמצא בחשבשבת לבקשה הזו
-- material_item_index — האינדקס הנעול: תווית ← מק"ט. אחרי שנעל, בקשה חוזרת שואלת את הסוכן רק על הפריט הזה.
-- source: match (התאמה בטוחה) / manual (אדם קבע, גובר). item: הרכש האחרון שנראה, למקרה שהשרת לא עונה
alter table station_materials add column if not exists label jsonb;
alter table material_requests add column if not exists hash_item jsonb;
create table if not exists material_item_index (
  plant_id text not null references plants(id) on delete cascade,
  label_key text not null,
  item_key text not null,
  item jsonb,
  source text not null default 'match',
  locked_by_name text not null default '',
  locked_at timestamptz not null default now(),
  hits integer not null default 0,
  primary key (plant_id, label_key)
);
