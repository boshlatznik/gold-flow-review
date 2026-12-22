-- ספק חיצוני, P4 (בעלים 23.11): משלוח לספק על המשאית — נקודת עצירה בסידור היום, בלי תעודת משלוח ללקוח. 🔒 אושר ע״י הבעלים, 23.11 (מריצים רק אחרי סקירה, מיזוג, גיבוי וריצה יבשה).
-- ext_shipments: ספק × יום × משאית; היעדים (ext_allocations.shipment_id) שעל המשאית. partners.ship_*: כתובת הספק לעצירה.
-- תוספת בלבד. Down: drop table ext_shipments; alter table partners drop column ship_address, drop column ship_city, drop column lat, drop column lng;
set local lock_timeout = '5s';

create table if not exists ext_shipments (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  partner_id text not null references partners(id),
  day date not null,
  device_id text not null references driver_devices(id) on delete cascade,
  status text not null default 'planned' check (status in ('planned', 'loaded', 'delivered', 'cancelled')),
  po_id text references purchase_orders(id) on delete set null,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists ext_shipments_uq on ext_shipments (plant_id, partner_id, day, device_id) where status in ('planned', 'loaded');
create index if not exists ext_shipments_day_idx on ext_shipments (plant_id, day);

alter table partners add column if not exists ship_address text not null default '';
alter table partners add column if not exists ship_city text not null default '';
alter table partners add column if not exists lat double precision;
alter table partners add column if not exists lng double precision;

-- ext_allocations.shipment_id (נוצרה ב־0300 בלי טבלה לקשר אליה): מפתח זר עכשיו. חוזר בבטחה
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'ext_allocations_shipment_fk') then
    alter table ext_allocations add constraint ext_allocations_shipment_fk foreign key (shipment_id) references ext_shipments(id) on delete set null;
  end if;
end $$;
