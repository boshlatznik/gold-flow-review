-- סיכון אספקה: מה הוערך בכל יום, כדי למדוד אחר כך מול מה שקרה בפועל (הדיוק המוצג = הסטייה החציונית של 30 הימים האחרונים).
-- הערכה אחת לפקע ליום; טעינה נוספת באותו יום מעדכנת אותה. פקע עם "מעט היסטוריה" (בלי מספר) לא נשמרת.

create table if not exists delivery_estimates (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  work_order_id text not null references work_orders(id) on delete cascade,
  est_day date not null,
  est_days numeric not null,
  est_finish date not null,
  due date,
  level text not null,
  sample integer not null default 0,
  created_at timestamptz not null default now(),
  unique (work_order_id, est_day)
);

create index if not exists delivery_estimates_plant_day_idx on delivery_estimates (plant_id, est_day);
