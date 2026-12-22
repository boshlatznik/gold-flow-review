-- יומן ביטולים (בעלים 18.11, 192289: "מי ביטל ולמה???", "תחזיר חזרה ותנהל רישום לדבר כזה - ביטול הזמנה צריך להיות מתועד!").
-- כל ביטול של שורת הזמנה / פקע וכל החזרה מביטול נרשמים כאן: מי, מתי, למה. השורה לא מתעדכנת ולא נמחקת — גם אחרי החזרה הביטול נשאר.
-- עד היום החזרה מביטול מחקה מהשורה את הסיבה ואת שם המבטל, ושורה בלי מספר הזמנה פנימי (מהמערכת הישנה) לא נרשמה בשום יומן.
create table if not exists order_cancellations (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  order_id text not null,
  job_no text not null default '',
  action text not null check (action in ('cancel', 'restore')),
  reason text not null default '',
  by_name text not null default '',
  at timestamptz not null default now()
);
create index if not exists order_cancellations_order_idx on order_cancellations (order_id, at);

-- מה שכבר מבוטל היום נכנס ליומן כמו שהוא רשום על השורה (שם ריק = לא נרשם מי)
insert into order_cancellations (id, plant_id, order_id, job_no, action, reason, by_name, at)
select 'oc-' || o.id, o.plant_id, o.id, o.job_no, 'cancel', coalesce(o.cancel_reason, ''), coalesce(o.cancelled_by_name, ''), o.cancelled_at
from orders o
where o.cancelled_at is not null
on conflict (id) do nothing;

-- 192289 (לקוח ד, 51502): בוטלה 4.11 20:55 "לא נכונה" בלי שם, והוחזרה למסך הפתיחה ב־18.11 בבקשת הבעלים — ההחזרה מחקה את הסיבה מהשורה
insert into order_cancellations (id, plant_id, order_id, job_no, action, reason, by_name, at)
select x.id, o.plant_id, o.id, o.job_no, x.action, x.reason, x.by_name, x.at::timestamptz
from orders o
cross join (values
  ('oc-192289-cancel', 'cancel', 'לא נכונה', '', '2026-11-04 20:55:00+02'),
  ('oc-192289-restore', 'restore', 'בקשת הבעלים: "תחזיר חזרה" (נרשם אחר כך, השעה בקירוב)', 'תם', '2026-11-18 10:55:00+02')
) as x(id, action, reason, by_name, at)
where o.job_no = '192289' and o.item_code = '51502' and o.cancelled_at is null
  and (select count(*) from orders y where y.job_no = '192289' and y.item_code = '51502') = 1
on conflict (id) do nothing;
