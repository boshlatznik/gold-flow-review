create table if not exists plant_counters (
  plant_id text primary key references plants(id) on delete cascade,
  next_order integer not null default 1001,
  next_job integer not null default 1
);

alter table orders add column if not exists internal_no integer;

with grouped as (
  select plant_id, order_no, min(created_at) as opened
  from orders
  group by plant_id, order_no
),
ranked as (
  select plant_id, order_no,
         1000 + row_number() over (partition by plant_id order by opened, order_no) as n
  from grouped
)
update orders o
set internal_no = r.n
from ranked r
where o.plant_id = r.plant_id
  and o.order_no = r.order_no
  and o.internal_no is null;

insert into plant_counters (plant_id, next_order, next_job)
select p.id,
  coalesce((select max(o.internal_no) from orders o where o.plant_id = p.id), 1000) + 1,
  coalesce((
    select max(o.job_no::int) from orders o
    where o.plant_id = p.id and o.job_no ~ '^[0-9]+$'
  ), 0) + 1
from plants p
on conflict (plant_id) do update set
  next_order = greatest(plant_counters.next_order, excluded.next_order),
  next_job = greatest(plant_counters.next_job, excluded.next_job);

create index if not exists orders_internal_idx on orders (plant_id, internal_no);
