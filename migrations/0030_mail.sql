-- תיבות Microsoft 365 (@plant.example): קריאה, הצעות וטיוטות. שום דבר לא נשלח או נכתב לייצור בלי אישור מנהל מורשה.
--
-- mailboxes:      תיבה אחת לכל משתמש. status: connected / disconnected / error. תיבה מנותקת לא נסרקת.
--                 subscription_*: מנוי שינויים של Graph (קרוב לזמן אמת). delta_link: לסריקת השלמה.
-- mail_messages:  מה שנקרא — מטא־דאטה ותקציר הנדרש להצעה בלבד, לא עותק של התיבה. ייחודי לפי (תיבה, מזהה Graph),
--                 ו־internet_message_id מונע עיבוד כפול של אותו מייל בכמה תיבות.
-- mail_proposals: הצעה לפעולה (הוראה, הערת תחנה, תזכורת, תשובת סטטוס, הזמנה חדשה). status: pending / approved / rejected / blocked.
-- mail_events:    יומן: נקרא, דולג, הוצע, אושר, נדחה, נשלח, שגיאה — מי, מתי, מה.
-- mail_ignore:    שולח / דומיין / תיקייה שהמנהל סימן כלא־רלוונטיים.
-- reminders:      תזכורת לעובד ייצור (מהצעה שאושרה). אחת לכל (מייל, עובד, פקע).
-- members.can_approve_mail: מנהל מורשה לאשר פעולות מהמייל.

alter table members add column if not exists can_approve_mail boolean not null default false;
update members set can_approve_mail = true where role = 'manager';

create table if not exists mailboxes (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null,
  address text not null,
  status text not null default 'connected',
  last_error text not null default '',
  last_scan_at timestamptz,
  last_test_at timestamptz,
  subscription_id text not null default '',
  subscription_expires timestamptz,
  client_state text not null default '',
  delta_link text not null default '',
  connected_by_name text not null default '',
  created_at timestamptz not null default now(),
  unique (plant_id, user_id),
  unique (plant_id, address)
);

create table if not exists mail_messages (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  mailbox_id text not null references mailboxes(id) on delete cascade,
  graph_id text not null,
  internet_message_id text not null default '',
  conversation_id text not null default '',
  from_address text not null default '',
  from_name text not null default '',
  subject text not null default '',
  received_at timestamptz,
  excerpt text not null default '',
  attachments text not null default '[]',
  state text not null default 'processed',
  skip_reason text not null default '',
  created_at timestamptz not null default now(),
  unique (mailbox_id, graph_id)
);
create index if not exists mail_messages_imid_idx on mail_messages (plant_id, internet_message_id);
create index if not exists mail_messages_conv_idx on mail_messages (plant_id, conversation_id);

create table if not exists mail_proposals (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  message_id text not null references mail_messages(id) on delete cascade,
  kind text not null,
  confidence real not null default 0,
  summary text not null default '',
  payload text not null default '{}',
  match text not null default '{}',
  ambiguity text not null default '',
  status text not null default 'pending',
  decided_by_name text not null default '',
  decided_at timestamptz,
  reason text not null default '',
  result text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists mail_proposals_status_idx on mail_proposals (plant_id, status, created_at desc);

create table if not exists mail_events (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  mailbox_id text,
  message_id text,
  proposal_id text,
  action text not null,
  detail text not null default '',
  user_name text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists mail_events_idx on mail_events (plant_id, created_at desc);

create table if not exists mail_ignore (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null check (kind in ('sender', 'domain', 'folder')),
  value text not null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  unique (plant_id, kind, value)
);

create table if not exists reminders (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null,
  work_order_id text references work_orders(id) on delete cascade,
  text text not null,
  source text not null default '',
  source_message_id text,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  done_at timestamptz
);
create unique index if not exists reminders_once on reminders (source_message_id, user_id, coalesce(work_order_id, '')) where source_message_id is not null;
create index if not exists reminders_user_idx on reminders (plant_id, user_id, done_at);
