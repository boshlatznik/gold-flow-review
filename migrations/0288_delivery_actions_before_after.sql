-- LOGIX שלב 2: יומן מורחב — ערך קודם, ערך חדש וסיבה לכל פעולה ביומן המשלוחים. עמודות nullable בלבד, בלי ברירת מחדל כבדה.
alter table delivery_actions add column if not exists before jsonb;
alter table delivery_actions add column if not exists after jsonb;
alter table delivery_actions add column if not exists reason text;
