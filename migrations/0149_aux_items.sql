-- חומרי עזר (בעלים 2.11.2026, SH02): "זה מבלט בו משתמשים לביצוע העבודה ... ויהיו מקטים נוספים שאגדיר אותם כחומרי עזר שלא נכנסים לייצור
-- אלא רק מחוייבים עם האספקה". סימון על כרטיס הפריט, ומועתק לשורת ההזמנה. שורה כזו לא מגיעה למסך הפתיחה ולא נפתחת לה פקע.
-- כשיוצאת התעודה הראשונה של ההזמנה השורה נרשמת עליה (aux_delivery_id) ונשלחת לחשבשבת באותו מסמך. בתעודה המודפסת היא לא מופיעה.
alter table items add column if not exists aux boolean not null default false;
alter table orders add column if not exists aux boolean not null default false;
alter table orders add column if not exists aux_delivery_id text references deliveries(id) on delete set null;
create index if not exists orders_aux_delivery_idx on orders (aux_delivery_id) where aux_delivery_id is not null;
create index if not exists orders_aux_waiting_idx on orders (plant_id, order_code) where aux and aux_delivery_id is null;

-- חיוב בלי תעודה: מסמך לחשבשבת בלי הדפסה, למשל כשהעבודה בוטלה אחרי שהמבלט נעשה. סדרת מספרים A משלו, והוא לא מופיע ברשימות התעודות
alter table deliveries add column if not exists kind text not null default 'note';

-- SH02 הוא חומר עזר מהיום הראשון (בעלים 2.11: "כלל קבוע"), בכל כתיב: אותו מפתח כמו בכרטיס הפריט (code_key). לא במפעלי ניסיון: להם יש הדגמה משלהם
insert into items (id, plant_id, item_code, description, origin, aux)
select distinct on (o.plant_id) 'aux-sh02-' || o.plant_id, o.plant_id, 'SH02', 'מבלט', 'order', true
from orders o
where regexp_replace(lower(o.item_code), '[^a-z0-9א-ת]', '', 'g') = 'sh02'
  and not exists (select 1 from trial_plants t where t.plant_id = o.plant_id)
  and not exists (select 1 from items i where i.plant_id = o.plant_id and i.code_key = 'sh02');

update items set aux = true where code_key = 'sh02' and not exists (select 1 from trial_plants t where t.plant_id = items.plant_id);
-- כרטיס שמוזג: הסימון על הכרטיס שנשאר
update items k set aux = true from items m
where m.plant_id = k.plant_id and m.code_key = 'sh02' and m.merged_into = k.id
  and not exists (select 1 from trial_plants t where t.plant_id = k.plant_id);

-- שורות שעוד לא נפתחה להן פקע יורדות ממסך הפתיחה, בכתיב של הכרטיס: SH02 כשיש כרטיס כזה, כי זה הפריט בחשבשבת. שורה של המערכת הישנה (בלי הזמנה פנימית) נשארת כמו שהיא
-- גם שורה בכתיב של כרטיס שמוזג לכרטיס מסומן. שורה שכבר יצאה בתעודה נשלחה לחשבשבת: סימון היה מחייב אותה שוב
update orders o set aux = true,
  item_code = coalesce(
    (select i.item_code from items i where i.plant_id = o.plant_id and i.code_key = 'sh02' and i.status <> 'merged'
     order by (i.item_code = 'SH02') desc, (i.status = 'active') desc, i.item_code limit 1),
    (select k.item_code from items m join items k on k.id = m.merged_into where m.plant_id = o.plant_id and m.code_key = 'sh02' order by k.item_code limit 1),
    o.item_code)
where coalesce(o.order_code, '') <> ''
  and regexp_replace(lower(o.item_code), '[^a-z0-9א-ת]', '', 'g') in (
    select 'sh02'
    union
    select a.code_key from items a where a.plant_id = o.plant_id and a.aux
    union
    select c.code_key from items c join items a on a.id = c.merged_into where c.plant_id = o.plant_id and a.aux
  )
  and not exists (select 1 from trial_plants t where t.plant_id = o.plant_id)
  and not exists (select 1 from work_orders w where w.order_id = o.id and w.status <> 'cancelled')
  and not exists (select 1 from wo_parts p where p.order_id = o.id)
  and not exists (select 1 from delivery_lines d where d.order_id = o.id);
