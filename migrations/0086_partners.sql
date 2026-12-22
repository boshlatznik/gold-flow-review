-- ספקים ולקוחות לקליטת מיילים: מי השולח, ומה התפקיד שלו מולנו — כדי לשאול את ה־AI את השאלה הנכונה (או לא לשאול בכלל).
-- • supplier — ספק בלבד: שרשור מיילים ממנו לא נבדק כהזמנת לקוח.
-- • both — גם לקוח וגם ספק (לקוח א, ספק לו): בודקים כיוון — מי הנפיק את המסמך ולמי.
-- • customer — לקוח בלבד: בודקים אם זו הזמנה או שרשור בנושא אחר (סטטוס, תלונה, הצעת מחיר, גרפיקה).
-- אנשי הקשר: כל כתובת מייל שמתכתבת איתנו, למי היא שייכת, מתי נראתה וכמה פעמים.
create table if not exists partners (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  name text not null,
  role text not null default 'customer' check (role in ('customer', 'supplier', 'both')),
  tax_id text not null default '',
  domains text not null default '',
  customer_name text not null default '',
  note text not null default '',
  decided_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists partners_plant on partners (plant_id);
create index if not exists partners_tax on partners (plant_id, tax_id);

create table if not exists partner_contacts (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  partner_id text not null references partners(id) on delete cascade,
  email text not null,
  name text not null default '',
  phone text not null default '',
  mails integer not null default 0,
  last_seen timestamptz,
  created_at timestamptz not null default now(),
  unique (plant_id, email)
);
create index if not exists partner_contacts_partner on partner_contacts (partner_id);

-- מה הניתוב החליט על כל מייל (לדוח לאישור המנהל ולמידה): ההחלטה, הסיבה, מי השולח לפי הרשימה, ואיזו שאלה נשאלה
create table if not exists mail_routes (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  message_key text not null,
  from_address text not null default '',
  original_sender text not null default '',
  subject text not null default '',
  partner_id text not null default '',
  partner_name text not null default '',
  role text not null default '',
  decision text not null,
  reason text not null default '',
  question text not null default '',
  ai_model text not null default '',
  result jsonb,
  review text not null default '',
  review_note text not null default '',
  reviewed_by text not null default '',
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (plant_id, message_key)
);
