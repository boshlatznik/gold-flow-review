-- תעודות משלוח אצל ספק חיצוני (בעלים 10.11): הספק סורק את השלטים שהוא הדפיס, שולח למשרד, המשרד מאשר,
-- ומקור + העתק יוצאים במדפסת השילוט של הספק.
-- • members.partner_id: משתמש של ספק. נחסם בכל פעולה שלא נפתחה לו במפורש (requireMember { partner: true }).
-- • machines.partner_id: המכונה של הספק בשלבים. משטח שיצא ממנה "אצל הספק".
-- • ship_scans.partner_id / sent_at: טיוטה של ספק, ומתי נשלחה למשרד. reminded_at: התזכורת אחרי 30 דקות.
-- • deliveries.partner_id: התעודה יצאה אצל הספק, ומודפסת במדפסת השילוט שלו.
alter table members add column if not exists partner_id text not null default '';
alter table machines add column if not exists partner_id text not null default '';
alter table ship_scans add column if not exists partner_id text not null default '';
alter table ship_scans add column if not exists sent_at timestamptz;
alter table ship_scans add column if not exists reminded_at timestamptz;
-- המשימה שנפתחה למשרד בשליחה: נסגרת לבד באישור או בהחזרה לעריכה
alter table ship_scans add column if not exists task_id text not null default '';
alter table deliveries add column if not exists partner_id text not null default '';
create index if not exists deliveries_partner_idx on deliveries (plant_id, partner_id, created_at desc) where partner_id <> '';
create index if not exists ship_scans_sent_idx on ship_scans (plant_id, sent_at) where sent_at is not null;
