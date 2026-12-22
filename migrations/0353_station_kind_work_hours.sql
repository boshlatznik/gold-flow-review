-- Station TYPE and work hours per plant (self-setup SaaS: a new plant must not inherit the reference plant's hardcoded behaviour).
-- Additive only; no existing row is rewritten, so the reference plant behaves exactly as before.
--
-- plant_stages.kind: what the station DOES (production / die / info / prepress / pack / ship / receiving / mount).
--   '' (the default) means "the kind of the built-in station with this id" (catalog.ts BUILTIN_KINDS): print, foil... = production, die = die,
--   paper = info, prepress = prepress, pack = pack, ship = ship, recv = receiving, mount = mount; any other id = production.
--   So every existing row keeps today's behaviour with no backfill. A station added under a new name gets the kind chosen for it.
-- The flag "prints labels" is the existing plant_stages.box_labels (0027); it is not duplicated here.
alter table plant_stages add column if not exists kind text not null default '';
alter table plant_stages drop constraint if exists plant_stages_kind_check;
alter table plant_stages add constraint plant_stages_kind_check
  check (kind in ('', 'production', 'die', 'info', 'prepress', 'pack', 'ship', 'receiving', 'mount'));

-- plant_work_hours: when machines are released automatically. No row = the reference plant's hours (Sun-Thu, lunch 13:00, end of day 17:00).
--   days: working weekdays, 0 = Sunday ... 6 = Saturday (lunch question only on them, and never on a holiday).
--   auto_release = false: no question and no automatic release at all (night-shift plants).
create table if not exists plant_work_hours (
  plant_id text primary key references plants(id) on delete cascade,
  days smallint[] not null default '{0,1,2,3,4}',
  lunch_on boolean not null default true,
  lunch_minute integer not null default 780 check (lunch_minute between 0 and 1439),
  eod_minute integer not null default 1020 check (eod_minute between 0 and 1439),
  auto_release boolean not null default true,
  updated_at timestamptz not null default now()
);
-- Down: drop table plant_work_hours; alter table plant_stages drop constraint plant_stages_kind_check; alter table plant_stages drop column kind;
