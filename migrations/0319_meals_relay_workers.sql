-- ה־worker של הוואטסאפ במחשב נוסף (הבעלים 30.11.2026: "תתקין וואטסאפ במחשב GOLD-SERVER"): עותק המתנה על GOLD-SERVER,
-- מכשיר מקושר שני של אותו מספר, כדי שהארוחות ימשיכו לעבוד כשמחשב הבוטים למטה (29.11 ה־worker היחיד נפל ליום שלם).
-- דופק לכל worker, מפתח משלו (sha256 בלבד), מצב הוואטסאפ שלו, והקוד לסריקה כשהוא מחכה לקישור. ומי לקח כל משימה.
-- תוספתי בלבד: טבלה חדשה ועמודה nullable אחת. Down (ידני): drop table meal_relay_workers; alter table meal_wa_jobs drop column taken_by;
set local lock_timeout = '5s';

create table if not exists meal_relay_workers (
  worker_id text primary key,
  -- primary לוקח משימות תמיד; standby רק כשאין primary חי ומחובר כבר 5 דקות (relay.server.ts)
  role text not null default 'primary' check (role in ('primary', 'standby')),
  -- מפתח ה־worker (gfw_…): רק ה־sha256 שלו. ריק = ה־worker משתמש בסוד הקבוע MEALS_WA_RELAY_TOKEN
  token_hash text not null default '',
  token_created_at timestamptz,
  -- כל פנייה (GET jobs / POST status)
  seen_at timestamptz,
  -- הפנייה האחרונה שבה הוואטסאפ שלו היה מחובר (או לא ידוע — worker ישן שלא מדווח). זה הדופק של "חי"
  ok_at timestamptz,
  -- connected / waiting_qr / connecting / logged_out / unknown
  wa_state text not null default 'unknown',
  wa_state_at timestamptz,
  -- הקוד לסריקה (מתחלף כל ~20 שניות), רק כל עוד wa_state = waiting_qr. זה לא מפתח הסשן: המפתחות נשארים רק בדיסק של המחשב
  qr text not null default '',
  qr_at timestamptz,
  version text not null default '',
  computer text not null default ''
);

alter table meal_wa_jobs add column if not exists taken_by text;
