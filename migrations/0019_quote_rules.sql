create table if not exists quote_rules (
  plant_id text primary key references plants(id) on delete cascade,
  payload text not null
);
