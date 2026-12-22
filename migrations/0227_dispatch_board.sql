-- לוח סידור משלוחים (בעלים 17.11: "לא מספיק נח ואינטואיטיבי ... אם מחליף מסלול יתקבל בקשה אוטומטית ... תגדיר טלפון אישי או של עבודה").

-- טלפון של עבודה: המעקב מתחיל לבד בשעות העבודה כשהאפליקציה פתוחה. אישי: רק בלחיצה (גם הניווט לתחנה הראשונה הוא לחיצה)
alter table driver_devices add column if not exists phone_kind text not null default 'personal';

-- בקשה לשינוי סדר מהנהג: גרירה בטלפון (order), דילוג (skip), או חתימה אצל לקוח שלא היה הבא בתור (arrived — נפתחת לבד).
-- אצל הנהג הסדר החדש חל מיד; המשרד מאשר (הסידור מתעדכן) או דוחה (הסדר המקורי חוזר לטלפון עם הודעה).
create table if not exists route_requests (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  device_id text not null references driver_devices(id) on delete cascade,
  day date not null,
  kind text not null,
  reason text not null default '',
  stop_key text not null default '',
  keys jsonb not null default '[]'::jsonb,
  before_keys jsonb not null default '[]'::jsonb,
  status text not null default 'pending',
  task_id text,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by_name text not null default '',
  seen_at timestamptz
);
create index if not exists route_requests_open_idx on route_requests (plant_id, day, status);
create index if not exists route_requests_device_idx on route_requests (device_id, day, created_at desc);

-- בדיקה מול חשבשבת: תעודה שכבר חויבה שם סופקה, ויוצאת מ"מחכות למשלוח". הריצה האחרונה, כדי לא לשאול בכל טעינה
create table if not exists note_hash_checks (
  plant_id text primary key references plants(id) on delete cascade,
  at timestamptz not null default now(),
  checked integer not null default 0,
  marked integer not null default 0,
  error text not null default ''
);
