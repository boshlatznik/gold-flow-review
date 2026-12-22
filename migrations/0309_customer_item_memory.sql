-- Order intake that learns, stage C (docs/specs/intake-learning-build.md §5, CTO 26.11.2026). Additive only.
--
-- 1. customer_item_memory: what the office saved as OUR item code for a line the reader read with the customer's own code, or with no
--    code and only a description. One row per plant + customer + key. match_kind 'code': match_key is the customer's code through
--    rules/item-key (itemKey). match_kind 'desc': match_key is the description through the same function. customer_code and description
--    keep the text as it was read, for the screen. seen: how many times a person saved item_code for the key. hits: saves that kept
--    the value this entry offered (it acts from the first sighting, on trial; 3 hits establish it; a correction on trial replaces
--    item_code at once). contradicted: corrections after it was established: 1 flags the entry, 2 stops it.
-- 2. plants.intake_item_memory: off / shadow / on, off by default. shadow records what the memory would have filled and changes nothing.
-- 3. plants.intake_model_choice + intake_model_target: the same three modes for "the cheapest model that is good enough" (design §5),
--    and the truth score a model must reach (95 of 100). order_formats.cheap_*: what that rule chose for a format, when, from how many
--    saved orders, at what average cost and time, and which model (at what cost) read the format until then, so shadow can be read back.
set local lock_timeout = '5s';

create table if not exists customer_item_memory (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  customer text not null,
  match_kind text not null check (match_kind in ('code', 'desc')),
  match_key text not null,
  customer_code text not null default '',
  description text not null default '',
  item_code text not null,
  seen integer not null default 1,
  hits integer not null default 0,
  contradicted integer not null default 0,
  last_seen timestamptz not null default now(),
  created_at timestamptz not null default now(),
  unique (plant_id, customer, match_kind, match_key)
);

alter table plants add column if not exists intake_item_memory text not null default 'off';
alter table plants drop constraint if exists plants_intake_item_memory_chk;
alter table plants add constraint plants_intake_item_memory_chk check (intake_item_memory in ('off', 'shadow', 'on')) not valid;
alter table plants validate constraint plants_intake_item_memory_chk;

alter table plants add column if not exists intake_model_choice text not null default 'off';
alter table plants drop constraint if exists plants_intake_model_choice_chk;
alter table plants add constraint plants_intake_model_choice_chk check (intake_model_choice in ('off', 'shadow', 'on')) not valid;
alter table plants validate constraint plants_intake_model_choice_chk;
alter table plants add column if not exists intake_model_target integer not null default 95;

alter table order_formats add column if not exists cheap_model text not null default '';
alter table order_formats add column if not exists cheap_orders integer not null default 0;
alter table order_formats add column if not exists cheap_cost_usd double precision;
alter table order_formats add column if not exists cheap_was_cost_usd double precision;
alter table order_formats add column if not exists cheap_ms integer;
alter table order_formats add column if not exists cheap_was_model text not null default '';
alter table order_formats add column if not exists cheap_at timestamptz;
