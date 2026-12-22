-- תאריך אספקה: הרחבה של השדה הקיים, לא תאריך מקביל.
--   orders.due_date           — התאריך המעודכן (מה שמוצג ומחושב בכל המסכים, כמו היום).
--   orders.original_due_date  — התאריך שנקבע בפתיחה. ננעל: נקבע אוטומטית בהכנסה ולא משתנה בעדכון.
--   delivery_slips            — כל שינוי: מערך → אל ערך, סיבה, פירוט, מי ומתי (נוסף changed_by_name).

alter table orders add column if not exists original_due_date date;

-- הזמנות קיימות: אם כבר נדחו — התאריך שלפני הדחייה הראשונה, אחרת התאריך הנוכחי
update orders o set original_due_date = coalesce(
  (select s.from_date from delivery_slips s where s.order_id = o.id order by s.created_at asc limit 1),
  o.due_date
)
where o.original_due_date is null;

create or replace function orders_lock_original_due() returns trigger language plpgsql as $$
begin
  if tg_op = 'INSERT' then
    if new.original_due_date is null then
      new.original_due_date := new.due_date;
    end if;
  elsif old.original_due_date is not null then
    new.original_due_date := old.original_due_date;
  elsif new.original_due_date is null then
    new.original_due_date := old.due_date;
  end if;
  return new;
end $$;

drop trigger if exists orders_original_due on orders;
create trigger orders_original_due before insert or update on orders
  for each row execute function orders_lock_original_due();

alter table delivery_slips add column if not exists changed_by_name text not null default '';
