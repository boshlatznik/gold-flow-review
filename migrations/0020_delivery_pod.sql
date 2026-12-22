alter table deliveries add column if not exists issued_at timestamptz;
alter table deliveries add column if not exists shipped_at timestamptz;
alter table deliveries add column if not exists pod_name text not null default '';
alter table deliveries add column if not exists pod_mime text not null default '';
alter table deliveries add column if not exists pod_data text not null default '';
