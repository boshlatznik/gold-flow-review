-- (1) נתוני אריזה וסידור על משטח הם נתוני המבלט (בעלים 16.11.2026: "נתוני אירוז וסידור על משטח הם חלק מנתוני המבלט - אלא אם נשמרו למקט ספציפי!").
--     dies.pack_layout: JSON של קרטונים בקומה, קומות, סוג משטח… (null = עוד לא הושלם מההיסטוריה של ה־DOT).
-- (2) ערך מיוחד נשמר ללקוח + מק״ט + פרטים, לא למק״ט לבד (בעלים 16.11: "לפעמים מקט מסוים משתמש עם מספר לקוחות שונים, וההבדל
--     הוא בפרטים עצמם ... גם שם הלקוח, גם המקט וגם הפרטים, ואז זה שומר את הערך המיוחד. כל שאר העבודות זה רק עבור דוט"):
--     אריזה "רק לפקע הזו" (item_pack), תווית מיכל לפי בקשת הלקוח (customer_labels), שילוט משטח מיוחד (customer_signs — חדש).
--     המפתח נשמר מנורמל: בלי רווחים בקצוות ובלי רווחים כפולים (rules/special-key.ts).
do $$
begin
  alter table dies add column if not exists pack_layout text;

  -- אריזה למק״ט: הלקוח והפרטים של הפקע שעליה נשמרה (item_pack.wo_no)
  alter table item_pack add column if not exists layout text not null default '{}';
  alter table item_pack add column if not exists customer text not null default '';
  alter table item_pack add column if not exists details text not null default '';
  update item_pack p set customer = x.customer, details = x.details
  from (
    select distinct on (w.plant_id, w.wo_no) w.plant_id, w.wo_no,
           regexp_replace(btrim(o.customer), '\s+', ' ', 'g') as customer,
           regexp_replace(btrim(o.details), '\s+', ' ', 'g') as details
    from work_orders w join orders o on o.id = w.order_id
    order by w.plant_id, w.wo_no, w.created_at desc
  ) x
  where x.plant_id = p.plant_id and x.wo_no = p.wo_no and p.wo_no <> '';
  alter table item_pack drop constraint if exists item_pack_pkey;
  alter table item_pack add primary key (plant_id, customer, item_code, details);

  -- תווית לפי בקשת הלקוח: עד היום ללקוח (כל הפריטים) או לפריט, ומודפסת בפקע שסומנה (orders.custom_label).
  -- כל פקע שסומנה מקבלת את התבנית שלה (של הפריט, אחרת של הלקוח) על המפתח שלה; תבנית שאף פקע לא מדפיסה — נמחקת
  alter table customer_labels add column if not exists details text not null default '';
  alter table customer_labels drop constraint if exists customer_labels_plant_id_customer_item_code_key;
  if not exists (select 1 from pg_constraint where conname = 'customer_labels_key') then
    alter table customer_labels add constraint customer_labels_key unique (plant_id, customer, item_code, details);
  end if;
  insert into customer_labels (id, plant_id, customer, item_code, details, data, updated_by, updated_at)
  select gen_random_uuid()::text, x.plant_id, x.customer, x.item_code, x.details, x.data, x.updated_by, x.updated_at
  from (
    select distinct on (o.plant_id, k.customer, k.item_code, k.details)
           o.plant_id, k.customer, k.item_code, k.details, cl.data, cl.updated_by, cl.updated_at
    from orders o
    cross join lateral (select regexp_replace(btrim(o.customer), '\s+', ' ', 'g') as customer,
                               regexp_replace(btrim(o.item_code), '\s+', ' ', 'g') as item_code,
                               regexp_replace(btrim(o.details), '\s+', ' ', 'g') as details) k
    join customer_labels cl on cl.plant_id = o.plant_id and regexp_replace(btrim(cl.customer), '\s+', ' ', 'g') = k.customer
      and (cl.item_code = '' or regexp_replace(btrim(cl.item_code), '\s+', ' ', 'g') = k.item_code)
    where o.custom_label
    order by o.plant_id, k.customer, k.item_code, k.details, (cl.item_code = ''), cl.updated_at desc
  ) x
  on conflict (plant_id, customer, item_code, details) do update set data = excluded.data, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
  delete from customer_labels cl
  where not exists (
    select 1 from orders o
    where o.plant_id = cl.plant_id and o.custom_label
      and regexp_replace(btrim(o.customer), '\s+', ' ', 'g') = cl.customer
      and regexp_replace(btrim(o.item_code), '\s+', ' ', 'g') = cl.item_code
      and regexp_replace(btrim(o.details), '\s+', ' ', 'g') = cl.details
  );

  -- שילוט משטח מיוחד (מה לא מודפס בשלט): עד היום להזמנה (orders.sign_hide). מעכשיו למפתח — מההזמנה האחרונה שלו שיש לה בחירה.
  -- orders.sign_hide נשאר העותק שהשלטים קוראים, ומתעדכן מהמפתח (בשמירה ובפתיחת הפקע)
  create table if not exists customer_signs (
    plant_id text not null references plants(id) on delete cascade,
    customer text not null,
    item_code text not null,
    details text not null default '',
    hide text not null default '',
    updated_at timestamptz not null default now(),
    primary key (plant_id, customer, item_code, details)
  );
  insert into customer_signs (plant_id, customer, item_code, details, hide)
  select distinct on (o.plant_id, k.customer, k.item_code, k.details) o.plant_id, k.customer, k.item_code, k.details, o.sign_hide
  from orders o
  cross join lateral (select regexp_replace(btrim(o.customer), '\s+', ' ', 'g') as customer,
                             regexp_replace(btrim(o.item_code), '\s+', ' ', 'g') as item_code,
                             regexp_replace(btrim(o.details), '\s+', ' ', 'g') as details) k
  where o.sign_hide <> ''
  order by o.plant_id, k.customer, k.item_code, k.details, o.created_at desc
  on conflict do nothing;
  -- כל ההזמנות עם אותו מפתח — אותו שלט
  update orders o set sign_hide = s.hide
  from customer_signs s
  where s.plant_id = o.plant_id
    and s.customer = regexp_replace(btrim(o.customer), '\s+', ' ', 'g')
    and s.item_code = regexp_replace(btrim(o.item_code), '\s+', ' ', 'g')
    and s.details = regexp_replace(btrim(o.details), '\s+', ' ', 'g')
    and o.sign_hide <> s.hide;
end $$;
