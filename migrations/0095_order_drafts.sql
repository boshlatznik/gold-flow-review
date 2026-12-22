-- טיוטות של מסך פתיחת הזמנה (משתמש, 14.10.2026): "שמור טיוטה" שומר את הטופס בלי לפתוח הזמנה.
-- נשמר במסד (לא בדפדפן) כדי שאפשר יהיה להמשיך ממחשב אחר / מהטלפון. בלי קובץ ההזמנה עצמו.
create table if not exists order_drafts (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  title text not null default '',
  customer text not null default '',
  order_no text not null default '',
  lines integer not null default 0,
  data text not null default '{}',
  created_by text not null default '',
  created_by_name text not null default '',
  updated_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists order_drafts_plant_idx on order_drafts (plant_id, updated_at desc);

-- רשימת ההזמנות שנפתחו: לפי מספר ההזמנה הפנימי, מהחדשה לישנה
create index if not exists orders_plant_code_idx on orders (plant_id, order_code);
