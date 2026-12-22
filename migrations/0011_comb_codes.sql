alter table plant_counters add column if not exists next_comb integer not null default 1;
alter table work_orders add column if not exists comb_code text not null default '';
