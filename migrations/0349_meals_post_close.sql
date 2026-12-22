-- 0349: meals after closing (the owner 9.12.2026: on 8.12 at 11:03 an addition was written in the group after closing, the restaurant counted 11 and the system had 10,
-- and nobody was told). Additive only: two new tables, nothing existing is changed.
--   meal_late_suggestions: one row per WhatsApp message that asked for a late meal after closing (unique plant + chat + message, so a re-read
--     never adds twice). 'applied' = written as an ordinary late meal (meal_orders late = true + meal_late_log, line_id), 'asked' = not safe to write
--     (ambiguous / missing name, or the sender is not an owner / admin): nothing written, one question went to the group and the late screen shows it,
--     'undone' = the meal was undone on the late screen, 'dismissed' = the question was closed by a manager, 'pending' = the moment between reading and
--     writing (a crash there is retried by the next read). Never sent to the restaurant.
--   meal_restaurant_counts: the restaurant's own count for a day ("11 היום"), one row per plant and day (the latest message wins).
-- The daily check claims use the existing meal_auto_actions (ref = day, action check:match / check:mismatch / check:mail / check:nocount).
create table if not exists meal_late_suggestions (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  chat text not null,
  msg_id text not null,
  sender text not null default '',
  sender_name text not null default '',
  employee_user_id text not null default '',
  name text not null default '',
  note text not null default '',
  source_text text not null default '',
  trusted boolean not null default false,
  ask_reason text not null default '',
  status text not null default 'pending' check (status in ('pending', 'applied', 'asked', 'undone', 'dismissed')),
  line_id text not null default '',
  decided_by text not null default '',
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  unique (plant_id, chat, msg_id)
);
create index if not exists meal_late_suggestions_day_idx on meal_late_suggestions (plant_id, day, status);

create table if not exists meal_restaurant_counts (
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  count integer not null check (count >= 0),
  chat text not null default '',
  msg_id text not null default '',
  msg_at timestamptz,
  created_at timestamptz not null default now(),
  primary key (plant_id, day)
);
