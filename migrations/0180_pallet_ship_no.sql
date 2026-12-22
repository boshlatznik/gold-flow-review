-- מספר משלוח (בעלים 10.11, 184626/1/1 ו־184626/2/1: שני השלטים אמרו "משטח 1"): רץ לכל הפקע, על משטחים שיוצאים לממתין למשלוח.
-- pallet_no ומספר התת־פקע לא משתנים. מה שכבר יצא: לפי סדר היצירה.
alter table pallets add column if not exists ship_no integer;
update pallets p set ship_no = x.n
from (
  select pl.id, row_number() over (partition by pl.plant_id, split_part(replace(w.wo_no, '/מ', '/'), '/', 1) order by pl.created_at, pl.id) as n
  from pallets pl join work_orders w on w.id = pl.source_wo_id
  where pl.kind = 'split' and pl.to_center in ('ship', 'מחסן', 'ממתין למשלוח')
) x
where p.id = x.id;
