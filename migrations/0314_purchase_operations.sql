-- קטלוג פעולות לקבלני משנה (CTO + הבעלים 29.11, END166). בהזמנה לקבלן משנה המק"ט הוא הפעולה (למשל 'הקמה') ולא המוצר שלנו,
-- והתיאור הוא "מק"ט המוצר · שם · פקע N" — בלי שם הלקוח שלנו. הקטלוג נבנה מהיסטוריית הרכש בחשבשבת (קריאה בלבד: תמונת ההזמנות
-- שכבר נקראה, purchase_snapshot) לספקים שברשימה, ונערך בניהול. רק טבלאות חדשות; שום דבר לא נכתב לחשבשבת.

-- הספקים שהקטלוג חל עליהם (ניתן להרחבה בניהול). מפתח = מפתח החשבון בחשבשבת
create table if not exists purchase_op_suppliers (
  plant_id text not null references plants(id) on delete cascade,
  supplier_key text not null,
  name text not null default '',
  updated_at timestamptz not null default now(),
  primary key (plant_id, supplier_key)
);

create table if not exists purchase_operations (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  -- המק"ט בהזמנה (כמו בחשבשבת), למשל 'הקמה'
  code text not null,
  name text not null default '',
  -- מפתחות הספקים שעושים את הפעולה; [] = כל הספקים שברשימה
  supplier_keys jsonb not null default '[]'::jsonb,
  -- השלב בייצור (''= כל שלב)
  center_id text not null default '',
  last_price numeric not null default 0,
  currency text not null default 'ש"ח',
  -- ההזמנה האחרונה בחשבשבת שבה הופיעה (מספר ותאריך), לתצוגה
  last_order text not null default '',
  source text not null default 'manual' check (source in ('manual', 'import')),
  active boolean not null default true,
  updated_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plant_id, code)
);
create index if not exists purchase_operations_plant_idx on purchase_operations (plant_id) where active;

-- הספקים הראשונים: חברת ספק טז (20527), וחשבונות ג.ר שכבר נלמדו במחירון קבלני המשנה
insert into purchase_op_suppliers (plant_id, supplier_key, name)
select p.id, '20527', 'חברת ספק טז' from plants p
on conflict do nothing;
insert into purchase_op_suppliers (plant_id, supplier_key, name)
select distinct plant_id, supplier_key, supplier_name from (
  select plant_id, supplier_key, supplier_name from purchase_subcontract_items
  union all
  select plant_id, supplier_key, supplier_name from purchase_subcontract_prices
) s
where supplier_key <> '' and (supplier_name like 'ג.ר%' or supplier_name like 'ג. ר%' or supplier_name like 'ג״ר%' or supplier_name like 'ג"ר%')
on conflict do nothing;
