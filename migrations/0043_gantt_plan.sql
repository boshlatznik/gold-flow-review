-- גאנט הייצור: תאריך התחלה וסיום מתוכננים לפקע, ויומן השינויים שלהם.
--   work_orders.plan_start / plan_end — ריק = מחושב מהנתונים הקיימים (שחרור, כניסה לתחנה, התחנות שנשארו). לא קיבולת ולא תזמון לדקה.
--   plan_changes — כל הזזה בגאנט: מי, מתי, תאריכים ישנים וחדשים, וסיבה (חובה כשהנדרש נפרץ או שההזזה יותר מיום).
-- לא נוגע במלאי, במספור או בתעודות משלוח.

alter table work_orders add column if not exists plan_start date;
alter table work_orders add column if not exists plan_end date;

create table if not exists plan_changes (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  work_order_id text not null references work_orders(id) on delete cascade,
  from_start date,
  from_end date,
  to_start date not null,
  to_end date not null,
  reason text not null default '',
  note text not null default '',
  changed_by text not null,
  changed_by_name text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists plan_changes_wo_idx on plan_changes (work_order_id, created_at);
