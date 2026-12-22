-- LOGIX שלב 3, החלטת בעלים 3: "תעודה עוברת לחשבשבת רק אחרי חתימה או אישור מנהל בלי חתימה".
-- אישור המנהל בלי חתימה נשמר כאן (מי, מתי, למה). זה לא חתימה ולא POD: רק היתר לשלוח לחשבשבת. תוספת בלבד, nullable.
alter table deliveries add column if not exists hash_release_at timestamptz;
alter table deliveries add column if not exists hash_release_by text;
alter table deliveries add column if not exists hash_release_reason text;
