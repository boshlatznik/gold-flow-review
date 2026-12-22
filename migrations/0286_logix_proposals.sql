-- LOGIX שלב 2: תור הצעות לאישור אדם (הבוט או סוכן מציעים; רק אדם מחליט — לעולם לא הבוט, החלטת בעלים 7 + 9).
-- kind: promise (תאריך מובטח) או note (המלצה חופשית). subject: על מה ההצעה (order:<id>:<part>, day:<יום>:<משאית> ...).
-- הצעה פתוחה אחת לכל (מפעל, סוג, נושא): הצעה חדשה על אותו נושא מחליפה את הפתוחה. תוספת בלבד.
create table if not exists logix_proposals (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null,
  subject text not null,
  payload jsonb not null default '{}'::jsonb,
  proposed_by text not null default '',
  proposed_by_name text not null default '',
  proposed_kind text not null default 'user' check (proposed_kind in ('user', 'bot')),
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text,
  decided_by_name text not null default '',
  decision text check (decision in ('approved', 'rejected')),
  reason text not null default ''
);
create unique index if not exists logix_proposals_open_idx on logix_proposals (plant_id, kind, subject) where decided_at is null;
create index if not exists logix_proposals_plant_idx on logix_proposals (plant_id, created_at desc);
