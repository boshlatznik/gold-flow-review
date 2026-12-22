-- מודול הרכש, חלק 4 (בעלים 16.11.2026: "קודם חלק 4"): PDF של ההזמנה ומייל לספק — מאחורי מתג כבוי.
-- הכללים (בעלים 3.11–16.11): קודם חשבשבת ורק אחר כך הספק — מייל יוצא רק אחרי שההזמנה נמצאה בחשבשבת וזהה ("מאומת");
-- המתג כבוי עד שהבעלים מדליק; גם כשהוא דולק — רק לספקים שהבעלים הוסיף לרשימה (הראשון: ג.ר). הזמנה שנמסרה בטלפון / WhatsApp — מסמנים.
create table if not exists purchase_settings (
  plant_id text primary key references plants(id) on delete cascade,
  mail_on boolean not null default false,
  -- מפתחות הספקים בחשבשבת שמקבלים מייל
  mail_suppliers text[] not null default '{}',
  -- ראש המסמך (שורה ראשונה = שם החברה, מתחת לחתימה), לכל מפעל — המודול נמכר בנפרד
  letterhead text not null default '',
  confirm_text text not null default 'נא לאשר את קבלת ההזמנה ואת מועד האספקה בהשבה למייל זה',
  updated_at timestamptz not null default now(),
  updated_by_name text not null default ''
);

-- המפעל של הבעלים (מחובר לחשבשבת, לא מפעל ניסיון): הפרטים כמו בתעודת המשלוח. המתג כבוי ורשימת הספקים ריקה
insert into purchase_settings (plant_id, letterhead, updated_by_name)
select h.plant_id, E'אות הזהב תעשיות אריזות ודפוס בע"מ\nטל׳ 09-5550010 · פקס 09-5550011 · user18@example.com · www.plant.example · ח.פ. 51-900003-8', 'מיגרציה 0219'
from hash_sync h
where not exists (select 1 from trial_plants t where t.plant_id = h.plant_id)
on conflict (plant_id) do nothing;

-- כתובות המייל של ספק (נשמרות מהשליחה הקודמת)
create table if not exists purchase_suppliers (
  plant_id text not null references plants(id) on delete cascade,
  supplier_key text not null,
  emails text not null default '',
  updated_at timestamptz not null default now(),
  primary key (plant_id, supplier_key)
);

alter table purchase_orders add column if not exists sent_at timestamptz;
alter table purchase_orders add column if not exists sent_via text not null default '';
alter table purchase_orders add column if not exists sent_to text not null default '';
alter table purchase_orders add column if not exists sent_by_name text not null default '';
alter table purchase_orders add column if not exists sent_note text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'purchase_orders_sent_via_check') then
    alter table purchase_orders add constraint purchase_orders_sent_via_check check (sent_via in ('', 'mail', 'phone', 'whatsapp', 'other'));
  end if;
end $$;
