-- שדות המאפיינים לכל שלב, מנוהלים מהמסך (ניהול → שלבים → שדות מאפיינים). ברירת המחדל היא הרשימה בקוד (CENTER_TRAITS);
-- שלב שנערך פעם אחת נשמר כאן במלואו (trait_layouts מסמן שנערך — גם אם הוסרו ממנו כל השדות).
create table if not exists trait_layouts (
  plant_id text not null references plants(id) on delete cascade,
  center_id text not null,
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (plant_id, center_id)
);

create table if not exists trait_fields (
  plant_id text not null references plants(id) on delete cascade,
  center_id text not null,
  -- מפתח הערך במאפייני הפקע (orders.center_traits[center][key]); שדות מהקוד שומרים את המפתח שלהם
  key text not null,
  label text not null,
  -- text / number / combo / store (בחירה ממחסן)
  control text not null default 'text',
  -- combo: רשימת האפשרויות (JSON)
  options text not null default '[]',
  -- store: pantone = מחסן צבע, die = מחסן מבלטים
  store text not null default '',
  -- עובד שמורשה לתחנה יכול לשנות את השדה (מנהל וקדם־דפוס — תמיד)
  worker_edit boolean not null default false,
  -- קישור לשדה במפרט ההזמנה (שדות מהקוד בלבד)
  spec text not null default '',
  position integer not null default 0,
  primary key (plant_id, center_id, key)
);
create index if not exists trait_fields_plant_idx on trait_fields (plant_id, center_id, position);
