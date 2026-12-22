alter table route_steps add column if not exists queue_pos integer;

create index if not exists route_steps_queue_idx on route_steps (center_id, queue_pos);
