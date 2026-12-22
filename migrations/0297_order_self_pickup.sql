-- Customer self-pickup (איסוף עצמי), 23.11.2026: the delivery method of an order, copied onto its delivery notes.
-- Additive: every existing row is 'delivery', as today. A pickup order stays in the ship queue and gets a note, but is never a truck stop.
-- The constraints are added NOT VALID and validated after, so the table is not scanned under the exclusive lock; the column default is
-- a constant, so adding it does not rewrite the table. Idempotent: drop constraint if exists before add.
set local lock_timeout = '5s';

alter table orders add column if not exists delivery_method text not null default 'delivery';
alter table orders drop constraint if exists orders_delivery_method_chk;
alter table orders add constraint orders_delivery_method_chk check (delivery_method in ('delivery', 'pickup')) not valid;
alter table orders validate constraint orders_delivery_method_chk;

alter table deliveries add column if not exists delivery_method text not null default 'delivery';
alter table deliveries drop constraint if exists deliveries_delivery_method_chk;
alter table deliveries add constraint deliveries_delivery_method_chk check (delivery_method in ('delivery', 'pickup')) not valid;
alter table deliveries validate constraint deliveries_delivery_method_chk;
