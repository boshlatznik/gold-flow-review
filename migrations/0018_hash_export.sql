alter table deliveries add column if not exists hash_doc text not null default '';
alter table deliveries add column if not exists hash_prm text not null default '';
