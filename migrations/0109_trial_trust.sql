-- מפעלי ניסיון — לפני שהקישור יוצא החוצה (משתמש, 20.10.2026: "תסגור את חמשת הפערים"):
-- • אימות מייל: הניסיון נפתח מיד, אבל 8 הקריאות (AI) נפתחות רק אחרי לחיצה על הקישור שנשלח למייל (נשמר גיבוב, לא הקישור).
-- • הודעת פרטיות ותנאים: איזו גרסה הוצגה בדלת ומתי; הסכמה לדיוור — תיבה נפרדת, לא מסומנת מראש.
-- • מחיקה: 60 יום אחרי הנעילה המפעל נמחק כולו. התזכורות (לפני הנעילה, לפני המחיקה) נשלחות פעם אחת — מתי נשלחו.

alter table trial_plants add column if not exists email_verified_at timestamptz;
-- sha256 של הקישור האחרון שנשלח (ריק = אין קישור פעיל); תקף 48 שעות מ־verify_sent_at, לשימוש אחד
alter table trial_plants add column if not exists verify_hash text not null default '';
alter table trial_plants add column if not exists verify_sent_at timestamptz;
alter table trial_plants add column if not exists verify_sends integer not null default 0;

alter table trial_plants add column if not exists privacy_version text not null default '';
alter table trial_plants add column if not exists privacy_at timestamptz;
alter table trial_plants add column if not exists marketing_ok boolean not null default false;
alter table trial_plants add column if not exists marketing_at timestamptz;

alter table trial_plants add column if not exists lock_mail_at timestamptz;
alter table trial_plants add column if not exists delete_mail_at timestamptz;

create index if not exists trial_plants_verify_idx on trial_plants (verify_hash) where verify_hash <> '';
create index if not exists trial_plants_locks_idx on trial_plants (locks_at);
