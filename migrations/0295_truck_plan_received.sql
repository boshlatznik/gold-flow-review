-- LOGIX שלב 4 (מצבי נסיעה): "אצל הנהג" = הנהג משך את הסידור המאושר. נרשם בפעם הראשונה ש־/api/driver/plan מחזיר סידור מאושר,
-- ומתאפס כשהמשרד מאשר מחדש. תוספת בלבד, nullable, בלי מילוי: שורות קיימות נשארות "מאושר" עד המשיכה הבאה.
alter table truck_day_plans add column if not exists received_at timestamptz;
