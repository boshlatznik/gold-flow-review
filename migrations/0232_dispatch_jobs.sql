-- פקעות בממתין למשלוח שעוד אין להן תעודה, בלוח הסידור (בעלים 17.11: "תוסיף את האפשרות להוסיף פקעות מתוך ממתין למשלוח שעוד לא הוצאה
-- להם תעודה ... ויתזכר ... אפשרות אספקה למקום שונה - לפי משטח או פקע").
--
-- שיבוץ מוקדם של הזמנה יכול להתחלק לחלקים (part): כל חלק עם המשטחים שלו (wo_ids, ריק = כל מה שבממתין), משאית ויום משלו,
-- ומקום אספקה משלו (מקום מהכרטיס או כתובת שהוקלדה). חלק בלי משאית (device_id ריק) שומר רק פיצול ומקום, עד שמשבצים.
alter table truck_planned_jobs add column if not exists part integer not null default 1;
alter table truck_planned_jobs add column if not exists wo_ids jsonb not null default '[]'::jsonb;
alter table truck_planned_jobs add column if not exists ship_location_id text;
alter table truck_planned_jobs add column if not exists ship_address text not null default '';
alter table truck_planned_jobs alter column device_id drop not null;
alter table truck_planned_jobs drop constraint if exists truck_planned_jobs_pkey;
alter table truck_planned_jobs add primary key (plant_id, order_id, part);

-- תזכורת להנפיק תעודה לפקע ששובצה להיום או למחר: משימה אחת לכל חלק וליום, נסגרת כשהשיבוץ יוצא (הונפקה תעודה, או בוטל)
create table if not exists job_note_reminders (
  plant_id text not null references plants(id) on delete cascade,
  order_id text not null,
  part integer not null,
  day date not null,
  task_id text not null,
  created_at timestamptz not null default now(),
  primary key (plant_id, order_id, part, day)
);
