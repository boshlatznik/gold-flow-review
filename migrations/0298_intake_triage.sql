-- מיון אוטומטי של תור הקליטה, שלב 2 (CTO, 24.11.2026): המתג, תור ההודעות לעובדת המשרד, ומפתח הבוט שמושך אותו. מוסיף בלבד, וכבוי.
--   plants.intake_auto_triage: off (כמו היום) / shadow (מחשב ורושם את ההחלטה עם ההצעה, לא פועל) / on (שלב 3 — עד אז כמו shadow).
--   intake_notices: הודעה לעובדת המשרד על כל טיוטה שנפתחה (שלב 3 כותב אליה); בוט הוואטסאפ מושך את הממתינות ומאשר שליחה. אחת להצעה.
--   intake_notice_bot: המפתח של הבוט (gfn_…), אחד למפעל, נוצר על ידי הבעלים, נשמר רק ה־sha256 — כמו intake_bot (0269).
-- הבדיקה נוספת NOT VALID ואז VALIDATE, כדי שהטבלה לא תיסרק תחת הנעילה; ברירת המחדל קבועה, ולכן העמודה לא כותבת את הטבלה מחדש.
set local lock_timeout = '5s';

alter table plants add column if not exists intake_auto_triage text not null default 'off';
alter table plants drop constraint if exists plants_intake_auto_triage_chk;
alter table plants add constraint plants_intake_auto_triage_chk check (intake_auto_triage in ('off', 'shadow', 'on')) not valid;
alter table plants validate constraint plants_intake_auto_triage_chk;

create table if not exists intake_notices (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  proposal_id text not null,
  draft_id text not null default '',
  kind text not null default 'draft' check (kind in ('draft')),
  text text not null,
  link text not null default '',
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  sent_ref text not null default '',
  cancelled_at timestamptz,
  cancel_reason text not null default '',
  attempts integer not null default 0,
  unique (plant_id, proposal_id, kind)
);
create index if not exists intake_notices_pending on intake_notices (plant_id, created_at) where sent_at is null and cancelled_at is null;

create table if not exists intake_notice_bot (
  plant_id text primary key references plants(id) on delete cascade,
  key_hash text not null default '',
  key_at timestamptz,
  seen_at timestamptz,
  revoked_at timestamptz,
  created_by_name text not null default ''
);
