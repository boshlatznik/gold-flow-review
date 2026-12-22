-- פתיחת מפעל עצמאית — /start (הבעלים 8.12.2026: "אני רוצה מערכת עובדת בתוך כמה ימים"; docs/platform/22-self-service-onboarding.md).
-- מפעל לקוח חדש באותו מסד (כל טבלה כבר לפי plant_id). רק הוספה: עמודות חדשות עם ברירת מחדל, וטבלה חדשה.
--
-- plants.edition: איזה סוג מפעל. 'internal' — כל מפעל שכבר קיים (אות הזהב, מפעלי ניסיון, בדיקות), כמו היום.
--   'pilot' — מפעל שנפתח באשף /start. בונה D (תוכניות ומגבלות, 0344) קורא את העמודה הזו; כאן אין עליה check, כדי שערכים
--   נוספים ייכנסו בלי לשנות את הקובץ הזה.
-- plants.country / currency / time_zone / lang: פרטי המפעל מהאשף ("" — לא נקבע; אות הזהב לא משתנה).
-- plants.logo_image: לוגו (data URL, כמו plants.stamp_image). "" — אין.
alter table plants add column if not exists edition text not null default 'internal';
alter table plants add column if not exists country text not null default '';
alter table plants add column if not exists currency text not null default '';
alter table plants add column if not exists time_zone text not null default '';
alter table plants add column if not exists lang text not null default '';
alter table plants add column if not exists logo_image text not null default '';

-- המסע באשף (מסמך 22 §1): שורה אחת לחשבון (user_id ייחודי — רענון, כניסה מחדש או לשונית חדשה ממשיכים את אותה שורה).
-- draft: מה שנבחר בשלבים 2–5 (לא סיסמאות). plant_id נקבע רק כשהמפעל נפתח, באותה טרנזקציה שבה נוצר.
-- verify_*: הקישור לאישור המייל (רק גיבוב). started_at / deadline_at: השעון של 30 הדקות, נקבע פעם אחת.
-- plant_ready_at — המפעל נפתח (readiness); first_action_at — הפקע / ההזמנה הראשונה נשמרה (first action).
create table if not exists onboarding_journeys (
  id text primary key,
  user_id text not null unique references "user"(id) on delete cascade,
  plant_id text references plants(id) on delete set null,
  lang text not null default 'he',
  step smallint not null default 2,
  draft jsonb not null default '{}'::jsonb,
  ip_hash text not null default '',
  verify_hash text not null default '',
  verify_sent_at timestamptz,
  verify_sends integer not null default 0,
  email_verified_at timestamptz,
  started_at timestamptz not null default now(),
  deadline_at timestamptz not null default (now() + interval '30 minutes'),
  plant_ready_at timestamptz,
  first_action_at timestamptz,
  updated_at timestamptz not null default now()
);

-- הספק של תחנה "אצל ספק" (הבעלים 9.12, שלב 3 באשף): partners.id של ספק המפעל, ברירת המחדל של התחנה. "" — אין. בונה K (עבודה אצל
-- ספקים) קורא אותו כשנפתחת הזמנת עבודה לספק. נכתב באשף; תחנות קיימות לא משתנות.
alter table plant_stages add column if not exists default_partner_id text not null default '';

create index if not exists onboarding_journeys_started_idx on onboarding_journeys (started_at);
create index if not exists onboarding_journeys_plant_idx on onboarding_journeys (plant_id) where plant_id is not null;
