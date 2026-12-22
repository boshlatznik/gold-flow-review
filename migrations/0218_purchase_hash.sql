-- מודול הרכש, חלק 3: הזמנה שאושרה → קובץ לחשבשבת (קוד 34) → קריאה חוזרת והשוואה.
-- בשלב הזה הקובץ יורד מהמסך ואיש ה־IT לשעבר קולט אותו בחלון היבוא (מאגר זמני לניסיון, או קבוע) — כמו שהוכח ב־15-16.11 על 26900021.
-- הקליטה האוטומטית (hash-sync) בנויה לתעודות משלוח ונשארת כמו שהיא; הזמנות רכש ייכנסו אליה רק אחרי ניסיון חי ובמילה של הבעלים.
--
-- hash_state: '' = עוד לא · file = הקובץ ירד, מחכים לקליטה · verified = נמצאה בחשבשבת וזהה · mismatch = נמצאה עם פער (hash_diff)
-- הזמנה שנמצאה בחשבשבת ננעלת: שינוי וביטול נעשים בחשבשבת עצמה (פ. נוספות ← שינוי הזמנות / סגירת מסמך).
alter table purchase_orders add column if not exists hash_state text not null default '';
alter table purchase_orders add column if not exists hash_diff text not null default '';
alter table purchase_orders add column if not exists hash_doc_id bigint;
alter table purchase_orders add column if not exists hash_checked_at timestamptz;
alter table purchase_orders add column if not exists file_at timestamptz;
alter table purchase_orders add column if not exists file_by_name text not null default '';
alter table purchase_orders add column if not exists file_version integer;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'purchase_orders_hash_state_check') then
    alter table purchase_orders add constraint purchase_orders_hash_state_check check (hash_state in ('', 'file', 'verified', 'mismatch'));
  end if;
end $$;
