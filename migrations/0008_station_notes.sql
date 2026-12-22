alter table orders add column if not exists station_notes text not null default '[]';
