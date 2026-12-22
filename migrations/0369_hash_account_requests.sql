-- פתיחת לקוח בחשבשבת בפתיחת ההזמנה (הבעלים 13.12.2026: "מנגנון שפותח את הלקוח בפתיחת ההזמנה אם הוא לא קיים ומקבל את מספר הלקוח
-- מהמספר הפנוי האחרון בחשבשבת"). שורה אחת ללקוח שצריך חשבון: נוצרת כשנפתחת הזמנה ללקוח בלי מס׳ לקוח בחשבשבת, והסוכן ב־MAIN_SERVER
-- מטפל בה (משייך חשבון קיים לפי ח.פ. / שם, או פותח חדש). המספר נשמר כאן עד שהסוכן קרא אותו בחזרה מחשבשבת, ורק אז עובר לכרטיס.
-- state: waiting (ממתין לסוכן) · writing (קיבל מספר, נשלח לכתיבה) · opened (נפתח ונקרא בחזרה) · linked (נמצא חשבון קיים)
--        · held (לא בטוח: שם דומה / כמה חשבונות — המשרד מחליט) · failed (הכתיבה נכשלה; why)
-- המפתח הייחודי (plant_id, account_key) הוא השמירה האחרונה מפני אותו מספר לשני לקוחות. הוספה בלבד.
-- Down (ידני): drop table hash_account_requests;
create table if not exists hash_account_requests (
  plant_id text not null references plants(id) on delete cascade,
  -- הכרטיס נמחק — הבקשה איתו; מיזוג מעביר אותה (rules/customer-refs.ts)
  customer_id text not null references customers(id) on delete cascade,
  order_no text not null default '',
  account_key text not null default '',
  state text not null default 'waiting' check (state in ('waiting', 'writing', 'opened', 'linked', 'held', 'failed')),
  why text not null default '',
  tries integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_at timestamptz,
  primary key (plant_id, customer_id)
);
create unique index if not exists hash_account_requests_key on hash_account_requests (plant_id, account_key) where account_key <> '';
create index if not exists hash_account_requests_open on hash_account_requests (plant_id, state) where state in ('waiting', 'writing');
-- RLS של טבלאות מפעל (כמו כל טבלה עם plant_id)
select gf_protect_plant_tables();
