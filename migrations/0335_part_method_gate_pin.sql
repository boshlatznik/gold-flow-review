-- Order route (approved design "הזמנה אחת, שני יעדים", the owner 4.12.2026 via the CTO, decisions 1 and 4). Additive only.
-- 1. A planned job part carries its own delivery method: null = inherit from the order (orders.delivery_method), as every row today.
--    'pickup' = the customer collects this part at the plant, so it takes no truck space; a sibling part of the same order can still go by truck.
-- 2. A customer ship location may carry a gate pin: where the truck actually unloads, separate from the printed address and its lat/lng.
--    All three null / empty = no pin, as every row today.
-- Nullable columns and a constant default: no table rewrite. The check is added NOT VALID and validated after. Idempotent.
set local lock_timeout = '5s';

alter table truck_planned_jobs add column if not exists delivery_method text;
alter table truck_planned_jobs drop constraint if exists truck_planned_jobs_delivery_method_chk;
alter table truck_planned_jobs add constraint truck_planned_jobs_delivery_method_chk
  check (delivery_method is null or delivery_method in ('delivery', 'pickup')) not valid;
alter table truck_planned_jobs validate constraint truck_planned_jobs_delivery_method_chk;

alter table customer_ship_locations add column if not exists gate_lat double precision;
alter table customer_ship_locations add column if not exists gate_lng double precision;
alter table customer_ship_locations add column if not exists gate_label text not null default '';
