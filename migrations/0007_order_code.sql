alter table orders add column if not exists order_code text;
alter table plant_counters add column if not exists order_year integer not null default 0;

with ranked as (
  select id,
         row_number() over (
           partition by plant_id
           order by coalesce(internal_no, 999999), created_at, job_no
         ) as n
  from orders
)
update orders o
set internal_no = r.n,
    order_code = lpad((extract(year from now())::int % 100)::text, 2, '0') || '/' || lpad(r.n::text, 5, '0')
from ranked r
where o.id = r.id
  and (o.order_code is null or o.order_code = '');

update plant_counters c
set
  order_year = extract(year from now())::int,
  next_order = coalesce((select max(o.internal_no) from orders o where o.plant_id = c.plant_id), 0) + 1;
