alter table orders add column if not exists spec text not null default '{}';
