-- מייל שנכשל בקליטה (14.10.2026: תמונה פסולה — ה־AI ענה 400 בכל משיכה, והתיבה נתקעה עליו):
-- כמה פעמים נכשל. אחרי 3 — נרשם "לבדיקה ידנית" והמשיכה ממשיכה הלאה.
create table if not exists mail_failures (
  plant_id text not null references plants(id) on delete cascade,
  mailbox_id text not null,
  message_key text not null,
  attempts integer not null default 0,
  last_error text not null default '',
  updated_at timestamptz not null default now(),
  primary key (mailbox_id, message_key)
);
