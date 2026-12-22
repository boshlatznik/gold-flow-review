-- ספק חיצוני, שלב P1 (בעלים 23.11: "הפקעות יופיעו בתוך ממתין למשלוח, בסקשן 'לספק חיצוני'"): ניתוב עבודה בשלב מסומן "outsource" לספקים ולמפעל.
-- פקע שהשלב הפעיל שלה בשלב כזה מקבלת ext_routes ("ממתין לניתוב"), מנהל הייצור מפצל אותה ל־ext_allocations (יעד: מכונה של ספק או של המפעל, וכמות),
-- והסכום חייב להיות בדיוק הכמות. אין כאן תעודת משלוח ללקוח ואין הזמנת רכש (P3). תוספת בלבד.
-- Down (להריץ ידנית): drop table ext_events; drop table ext_allocations; drop table ext_routes; alter table plant_stages drop column outsource;

set local lock_timeout = '5s';

alter table plant_stages add column if not exists outsource boolean not null default false;

create table if not exists ext_routes (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  wo_id text not null,
  step_id text not null,
  center_id text not null,
  qty integer not null check (qty >= 0),
  status text not null default 'pending_routing' check (status in ('pending_routing', 'routed', 'done', 'cancelled')),
  routed_by text not null default '',
  routed_by_name text not null default '',
  routed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (plant_id, step_id)
);
create index if not exists ext_routes_status_idx on ext_routes (plant_id, status);
create index if not exists ext_routes_wo_idx on ext_routes (wo_id);

-- יעד אחד של ניתוב: מכונה (של ספק, או של המפעל כש־partner_id ריק) וכמות. after: מה קורה אחרי הספק — חוזר אלינו (נסרק בקבלה) או יוצא ישר ללקוח (הספק מוציא תעודה)
create table if not exists ext_allocations (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  route_id text not null references ext_routes(id) on delete cascade,
  machine_id text not null,
  partner_id text not null default '',
  qty integer not null check (qty > 0),
  after text not null default 'return' check (after in ('return', 'direct')),
  pallet_wo_id text,
  status text not null default 'routed' check (status in ('routed', 'shipped_to_supplier', 'at_supplier', 'returned', 'received', 'done', 'cancelled')),
  po_id text,
  po_line_id text,
  shipment_id text,
  scanned_by_name text not null default '',
  scanned_at timestamptz,
  returned_qty integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ext_allocations_route_idx on ext_allocations (route_id);
create index if not exists ext_allocations_partner_idx on ext_allocations (plant_id, partner_id, status);
create unique index if not exists ext_allocations_pallet_uq on ext_allocations (pallet_wo_id) where pallet_wo_id is not null and status not in ('cancelled', 'done');

-- יומן שינויים: רק מוסיפים
create table if not exists ext_events (
  id bigserial primary key,
  plant_id text not null references plants(id) on delete cascade,
  route_id text,
  allocation_id text,
  at timestamptz not null default now(),
  by_id text not null default '',
  by_name text not null default '',
  action text not null,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists ext_events_route_idx on ext_events (plant_id, route_id, at);

create or replace function ext_append_only() returns trigger language plpgsql as $$
begin
  raise exception '%: append only', tg_table_name;
end $$;

drop trigger if exists ext_events_no_change on ext_events;
create trigger ext_events_no_change before update or delete on ext_events
  for each row execute function ext_append_only();

-- הכלל: ניתוב שנקבע ("routed" / "done") — סכום הכמויות של היעדים שלא בוטלו = הכמות של הניתוב. נבדק בסוף הטרנזקציה
create or replace function ext_route_sum_check() returns trigger language plpgsql as $$
declare
  rid text;
  r record;
  total bigint;
begin
  if tg_table_name = 'ext_routes' then
    rid := case when tg_op = 'DELETE' then old.id else new.id end;
  else
    rid := case when tg_op = 'DELETE' then old.route_id else new.route_id end;
  end if;
  select id, qty, status into r from ext_routes where id = rid;
  if not found or r.status not in ('routed', 'done') then return null; end if;
  select coalesce(sum(qty), 0) into total from ext_allocations where route_id = rid and status <> 'cancelled';
  if total <> r.qty then
    raise exception 'ext_route %: allocations sum % is not the route qty %', rid, total, r.qty;
  end if;
  return null;
end $$;

drop trigger if exists ext_routes_sum_check on ext_routes;
create constraint trigger ext_routes_sum_check after insert or update on ext_routes
  deferrable initially deferred for each row execute function ext_route_sum_check();
drop trigger if exists ext_allocations_sum_check on ext_allocations;
create constraint trigger ext_allocations_sum_check after insert or update or delete on ext_allocations
  deferrable initially deferred for each row execute function ext_route_sum_check();
