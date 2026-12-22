-- LOGIX שלב 1: תור החלטות לאדם (תוכנית audit/LOGIX-plan-for-GPT.md). משטח שנתבע פעמיים (kind pallet), או תעודה שמשובצת ביותר
-- מיום אחד (kind note_days). המערכת לא בוחרת לבד — גם לא "הראשון"; אדם מחליט, וההחלטה נשמרת כאן.
-- תוספת בלבד: טבלה חדשה, נכתבת רק במצב צל (מתג logix.shadow, כבוי כברירת מחדל).
create table if not exists duplicate_review (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null check (kind in ('pallet', 'note_days')),
  subject_id text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text,
  decision text
);

-- שורה פתוחה אחת לכל נושא: ניסיון נוסף מעדכן את הפרטים ולא פותח עוד שורה
create unique index if not exists duplicate_review_open on duplicate_review (plant_id, kind, subject_id) where decided_at is null;
