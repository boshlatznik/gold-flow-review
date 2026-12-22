-- תווית מיכל (בעלים 3.11, 190443: "החומר עבר לתחנת האריזה ... רשומה כמות בתחנה 0 - אמור להיות 1920", "צריך להשאיר את האפשרות לדווח שילוט משטח").
-- תווית מורידה מהיתרה לתיוג, אבל הסחורה עדיין בתחנה: היא יוצאת במשטח או ב"קידום יתרה". עד היום הכמות הזאת פשוט נעלמה מהפקע.
-- boxed_here: כמה קיבל תווית בתחנה הנוכחית ועוד לא יצא ממנה.
-- רץ פעם אחת דרך המיגרציות. לא להריץ ביד פעם נוספת: ההצהרה הראשונה דורסת ערכים חיים.
alter table work_orders add column if not exists boxed_here integer not null default 0;

set local nativ.legacy_sync = 'on';

-- תוויות בתחנה שהפקע עומדת בה עכשיו: הסחורה עדיין שם.
-- פקע שחזרה להתעדכן מהישנה: הכמות שלה נכתבה משם, ותווית מלפני כן לא נספרת.
update work_orders w set boxed_here = x.n
from (
  select b.work_order_id, sum(b.qty)::int as n
  from box_labels b
  join work_orders j on j.id = b.work_order_id
  where b.created_at > coalesce(j.legacy_synced_at, '-infinity'::timestamptz)
    and exists (select 1 from route_steps s where s.work_order_id = b.work_order_id and s.status = 'active' and s.center_id = b.center_id)
  group by b.work_order_id
) x
where x.work_order_id = w.id and w.status = 'released' and not w.legacy_sync;

-- תוויות בתחנה שהפקע כבר יצאה ממנה: הכמות ירדה ולא חזרה, ולכן הפקע המשיכה בלעדיה. היא חוזרת אליה (190443: באריזה 0, צריך 1,920).
-- לא נוגעים: פקע שנסגרה; תווית לפני שטאנץ או חיתוך שהכפילו את הכמות, כי אי אפשר להחזיר אחד לאחד.
-- הקודם שמור ב־snapshot של התנועה lgb-, והיא רשומה בזמן התווית האחרונה, כדי ש"שם 2 שע׳" בכרטיס לא יתאפס. הדרך חזרה: מיגרציה נגדית.
-- חזרה לגרסה קודמת ב־Vercel לא מחזירה את זה.
with lost_at as (
  select b.work_order_id, b.center_id, sum(b.qty)::int as n, max(b.created_at) as at
  from box_labels b
  join work_orders w on w.id = b.work_order_id
  where w.status = 'released' and not w.legacy_sync
    and b.created_at > coalesce(w.legacy_synced_at, '-infinity'::timestamptz)
    and not exists (select 1 from route_steps s where s.work_order_id = b.work_order_id and s.status = 'active' and s.center_id = b.center_id)
    and exists (select 1 from route_steps s where s.work_order_id = b.work_order_id and s.status = 'done' and s.center_id = b.center_id)
    and not (b.center_id = 'cut' and w.cut_step_id is not null)
    and not (b.center_id = 'die' and w.qty_in_sheets)
    and not exists (
      select 1 from route_steps later
      where later.work_order_id = b.work_order_id and later.status = 'done' and later.center_id in ('die', 'cut') and later.center_id <> b.center_id
        and later.seq > (select min(s.seq) from route_steps s where s.work_order_id = b.work_order_id and s.center_id = b.center_id)
    )
    and not exists (select 1 from movements m where m.id = 'lgb-' || w.id)
  group by b.work_order_id, b.center_id
),
lost as (
  select work_order_id, sum(n)::int as n, max(at) as at from lost_at group by work_order_id
),
before as (
  select w.id, w.plant_id, w.qty, w.gross_qty, l.n, l.at from work_orders w join lost l on l.work_order_id = w.id
),
raised as (
  update work_orders w set qty = b.qty + b.n, gross_qty = greatest(b.gross_qty, b.qty + b.n)
  from before b where w.id = b.id
  returning w.id
),
stations as (
  update runs r set good_qty = r.good_qty + x.n
  from (
    select distinct on (l.work_order_id, l.center_id) l.n, ru.id
    from lost_at l
    join route_steps s on s.work_order_id = l.work_order_id and s.center_id = l.center_id
    join runs ru on ru.step_id = s.id and ru.phase = 'done'
    order by l.work_order_id, l.center_id, ru.finished_at desc nulls last
  ) x
  where r.id = x.id
  returning r.id
)
insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at)
select 'lgb-' || b.id, b.plant_id, b.id, 'legacy',
       'תיקון כמות: ' || b.n || ' שקיבלו תווית מיכל ממשיכים עם הפקע · יתרה ' || b.qty || ' → ' || (b.qty + b.n),
       'system', json_build_object('qty', b.qty, 'grossQty', b.gross_qty)::text, b.at
from before b
on conflict (id) do nothing;
