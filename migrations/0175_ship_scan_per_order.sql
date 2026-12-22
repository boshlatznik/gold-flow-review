-- טיוטת סריקה לכל הזמנה (בעלים 9.11.2026: "הזמנות שונות צריכות לייצר מספר טיוטות כמספר ההזמנות, אפילו אם זה אותו לקוח").
-- עד היום טיוטה אחת למשתמש. המפתח של הזמנה: לקוח + מספר ההזמנה של הלקוח, ובלעדיו ההזמנה הפנימית.
-- טיוטה שכבר פתוחה נשארת כמו שהיא, עם המספר שלה, ומקבלת את ההזמנה של המשטח הראשון שלה.
alter table ship_scans add column if not exists order_key text not null default '';
update ship_scans s set order_key = coalesce((
  select o.customer || '|' || coalesce(nullif(lower(trim(o.order_no)), ''), nullif(o.order_code, ''), o.id)
  from ship_scan_pallets p join work_orders w on w.id = p.wo_id join orders o on o.id = w.order_id
  where p.scan_id = s.id order by p.added_at limit 1
), s.id)
where s.order_key = '';
alter table ship_scans drop constraint if exists ship_scans_plant_id_user_id_key;
create unique index if not exists ship_scans_user_order_idx on ship_scans (plant_id, user_id, order_key);
