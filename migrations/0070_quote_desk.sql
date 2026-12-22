-- הצעת מחיר ככלי עבודה של מנהל המכירות: סטטוס (טיוטה / נשלחה; "הפכה להזמנה" לפי order_id), גרסאות, ושליחה מ־Gmail.
-- הצעה שנשלחה לא נדרסת: עריכה שלה נשמרת כגרסה חדשה (root_id = ההצעה הראשונה, version 2, 3...).
-- sent_*: מתי, למי ומי שלח בפעם האחרונה. updated_at: עריכה של טיוטה (אותו מספר).
alter table quotes add column if not exists status text not null default 'draft';
alter table quotes add column if not exists version integer not null default 1;
alter table quotes add column if not exists root_id text;
alter table quotes add column if not exists sent_at timestamptz;
alter table quotes add column if not exists sent_to text not null default '';
alter table quotes add column if not exists sent_by text not null default '';
alter table quotes add column if not exists contact_id text not null default '';
alter table quotes add column if not exists updated_at timestamptz not null default now();
create index if not exists quotes_root_idx on quotes (plant_id, root_id);

-- אנשי קשר של לקוח (לפי שם הלקוח, גם לקוח שעוד לא נפתח בכרטיס לקוחות): שם, תפקיד, מייל
create table if not exists customer_contacts (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  customer text not null,
  name text not null,
  role text not null default '',
  email text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists customer_contacts_idx on customer_contacts (plant_id, customer);
