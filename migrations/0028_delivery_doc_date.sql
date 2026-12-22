-- תאריך מסמך לתעודת משלוח, נפרד מזמן היצירה.
-- ברירת מחדל: היום (שעון ישראל). אפשר להקדים לחודש הקודם בלבד (ראו setDeliveryDate / createDelivery).
-- מספר התעודה לא משתנה בגלל התאריך. שינוי נשמר: מי ומתי, ושורה ב־delivery_events (ישן → חדש).

alter table deliveries add column if not exists doc_date date;
update deliveries set doc_date = (created_at at time zone 'Asia/Jerusalem')::date where doc_date is null;
alter table deliveries alter column doc_date set default ((now() at time zone 'Asia/Jerusalem')::date);
alter table deliveries alter column doc_date set not null;

alter table deliveries add column if not exists doc_date_changed_by_name text not null default '';
alter table deliveries add column if not exists doc_date_changed_at timestamptz;

create index if not exists deliveries_doc_date_idx on deliveries (plant_id, doc_date desc);
