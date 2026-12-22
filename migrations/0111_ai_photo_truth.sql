-- הבדיקה ההפוכה של מודלי התמונה (בעלים, 20.10.2026): "קודם ניתוח התמונה והמידות, איסוף תשובות מכל המודלים, לאחר מכן
-- בדיקה מול קובץ ה־PDF — מי שהיה הכי קרוב בזמן הכי טוב הוא המנצח… המודלים יקבלו הוראות ב־SKILL… לא עושים השוואה בלי
-- ה־PDF". קובץ הסכין של היצרן לכל תמונת בדיקה, תשובות המודלים כמו שהגיעו, וה־SKILL של כל מודל.

-- קובץ הסכין (PDF / CF2) של תמונת הבדיקה, תפקידי הצבעים כשהם לא הרגילים, והאמת ממנו (GOLD-NEST truth.mjs: הסגנון
-- והמידות שבונים אותו מחדש, או none); בלי קובץ — התמונה לא נכנסת להשוואה
alter table ai_photo_refs add column if not exists die_file text not null default '';
alter table ai_photo_refs add column if not exists die_name text not null default '';
alter table ai_photo_refs add column if not exists die_roles jsonb not null default '{}'::jsonb;
alter table ai_photo_refs add column if not exists truth jsonb;
alter table ai_photo_refs add column if not exists image_hash text not null default '';

-- הרצה: התמונות שנכנסו אליה (עם קובץ סכין), ושלב 2 — הבדיקה מול הקבצים (הציונים, המנצח, ה־SKILL שנלמד)
alter table ai_photo_runs add column if not exists ref_ids jsonb not null default '[]'::jsonb;
alter table ai_photo_runs add column if not exists checked jsonb;
alter table ai_photo_runs add column if not exists checked_at timestamptz;

-- ה־SKILL של כל מודל (GOLD-NEST calibration.mjs learnSkill): הערות לפרומפט שלו, תיקון ההחטאה הקבועה במידות, חזרות וזמן
create table if not exists ai_photo_skills (
  plant_id text not null references plants(id) on delete cascade,
  model text not null,
  skill jsonb not null,
  learned_at timestamptz not null default now(),
  run_id text,
  primary key (plant_id, model)
);

-- תשובות שכבר התקבלו: אותו מודל, אותה תמונה, אותו פרומפט ואותו SKILL — לא שואלים שוב
create table if not exists ai_photo_answers (
  plant_id text not null references plants(id) on delete cascade,
  key text not null,
  model text not null,
  answer jsonb not null,
  ms integer not null default 0,
  at timestamptz not null default now(),
  primary key (plant_id, key)
);
