-- LOGIX: אישור QA (תשובת בעלים 22.11). מאשרים: הבעלים, עובד המחסן (מכונה בממתין למשלוח), מנהל ייצור, אדמיניסטרציה.
-- truck_settings.logix_qa: null = אין QA במפעל (כמו היום, לא עוצר) | pallet = לכל משטח (ברירת המחדל כשמדליקים) | job = לפקע.
-- logix_qa_approvals: אישור אחד לנושא. scope pallet → subject = work_orders.id של המשטח; job → subject = orders.id.
alter table truck_settings add column if not exists logix_qa text;
create table if not exists logix_qa_approvals (
  plant_id text not null,
  scope text not null check (scope in ('pallet', 'job')),
  subject text not null,
  approved_by text not null,
  approved_by_name text not null default '',
  approved_at timestamptz not null default now(),
  primary key (plant_id, scope, subject)
);
