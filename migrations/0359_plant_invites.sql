-- פתיחת מפעל בהזמנה בלבד (הבעלים 9.12.2026: "אני אשלח לינק ללקוח לפתיחה - זה יפתח הכל"). תוספת בלבד.
--   • plant_invites: הזמנה חד־פעמית שבעל הפלטפורמה יוצר — רמז לשם המפעל, חבילה, תוקף (ברירת מחדל 7 ימים), ביטול. רק הגיבוב של
--     הקישור נשמר (token_hash, sha256). used_at — נוצל (נפתח חשבון ב־/start); journey_id / opened_plant_id — המסע והמפעל שנפתחו ממנו.
--   • plant_invite_events: כל שימוש בהזמנה — נוצרה, נפתחה, נוצלה, נדחתה (קישור שנוצל / פג / בוטל), בוטלה. שורות לא משתנות.
--   • onboarding_journeys.invite_id: מאיזו הזמנה נפתח המסע ("" — לפני ההזמנות).
create table if not exists plant_invites (
  id text primary key,
  token_hash text not null unique,
  plant_name_hint text not null default '',
  package_id text references plan_packages(id),
  note text not null default '',
  expires_at timestamptz not null,
  created_by text not null default '',
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by text not null default '',
  used_at timestamptz,
  used_by_user text not null default '',
  journey_id text not null default '',
  opened_plant_id text not null default ''
);
create index if not exists plant_invites_created_idx on plant_invites (created_at desc);

create table if not exists plant_invite_events (
  id bigserial primary key,
  invite_id text not null references plant_invites(id) on delete cascade,
  action text not null check (action in ('created', 'opened', 'used', 'refused', 'revoked', 'plant')),
  detail text not null default '',
  by_user text not null default '',
  ip_hash text not null default '',
  at timestamptz not null default now()
);
create index if not exists plant_invite_events_invite_idx on plant_invite_events (invite_id, at desc);

alter table onboarding_journeys add column if not exists invite_id text not null default '';
