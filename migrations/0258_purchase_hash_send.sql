-- מודול הרכש: שידור הזמנת רכש לחשבשבת דרך הסוכן (בעלים 20.11.2026: "כן, לבנות" — על "קליטה אוטומטית של הזמנת רכש דרך הסוכן").
-- עד היום: "קובץ לחשבשבת" הוריד IMOVEIN ואיש ה־IT לשעבר קלט ביד. מעכשיו: הזמנה מאושרת נכנסת לתור, hash-sync.ps1 כותב את הקובץ לתיקיית הקליטה
-- (אותה דרך של תעודות המשלוח, בריצה נפרדת — PRM אחד לקובץ), וקורא בחשבשבת (קריאה בלבד) מה נוצר.
-- hash_state: '' עוד לא · file הקובץ ירד ביד · queued בתור לשידור · sent נכתב לתיקיית הקליטה, מחכים לקליטה · failed לא נקלטה (hash_error)
--             · verified נמצאה בחשבשבת וזהה · mismatch נמצאה עם פער (hash_diff)
alter table purchase_orders drop constraint if exists purchase_orders_hash_state_check;
alter table purchase_orders add constraint purchase_orders_hash_state_check
  check (hash_state in ('', 'file', 'queued', 'sent', 'failed', 'verified', 'mismatch'));
alter table purchase_orders add column if not exists hash_error text not null default '';
alter table purchase_orders add column if not exists hash_batch text not null default '';
alter table purchase_orders add column if not exists hash_queued_at timestamptz;
alter table purchase_orders add column if not exists hash_sent_at timestamptz;

-- המתג של הבעלים: כבוי. כשהוא דולק, כל הזמנה שמאושרת נכנסת לתור — וזה מסמך אמיתי בחשבשבת (הקליטה האוטומטית היא הקבועה, -6)
alter table purchase_settings add column if not exists hash_auto boolean not null default false;

create index if not exists purchase_orders_hash_queue on purchase_orders (plant_id, hash_queued_at) where hash_state = 'queued';
