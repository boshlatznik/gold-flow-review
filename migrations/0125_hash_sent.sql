-- תעודות משלוח לחשבשבת (בעלים 29.10.2026: "כל תעודה שהוצאה ב gold flow תיראה בחשבשבת"): מתי ומי הוציא את התעודה בקובץ
-- לחשבשבת, ובאיזו אצווה. "נקלטה ידנית" (תעודה שהוקלדה בחשבשבת ביד) — אותו סימון, בלי אצווה.
alter table deliveries add column if not exists hash_sent_at timestamptz;
alter table deliveries add column if not exists hash_sent_by text not null default '';
alter table deliveries add column if not exists hash_batch text not null default '';
create index if not exists deliveries_hash_pending on deliveries (plant_id, doc_date) where hash_sent_at is null;
