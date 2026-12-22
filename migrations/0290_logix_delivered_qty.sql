-- LOGIX שלב 3, מסירה חלקית בתחנה (תוכנית LOGIX, "מסירה חלקית: כמות שנמסרה + סיבה לכל שורה; היתרה חוזרת למלאי").
-- תוספת בלבד, הכל nullable: null = נמסר כל מה שבשורה (כמו היום). רק כשהמתג דולק למשאית הנהג ממלא אותן, לפני החתימה.
-- qty של השורה לא משתנה: זה מה שהונפק ומודפס בתעודה.
alter table delivery_lines add column if not exists delivered_qty integer;
alter table delivery_lines add column if not exists delivered_reason text;
alter table delivery_lines add column if not exists delivered_at timestamptz;
alter table delivery_lines add column if not exists delivered_by text;
