-- מדפסת במשרד של ספק או לקוח. אותו תור (print_jobs) ואותו ערוץ של סוכן ההדפסה.
-- התוכנית אצל הספק נרשמת לבד (connector_enrollments) ומציגה קוד. הקוד נשמר רק כגיבוב,
-- חד-פעמי, ופג. באתר מדביקים את הקוד ובוחרים את הספק — אז נוצר סוכן (print_agents.partner_id)
-- והמדפסות נכנסות לרשימה. עד אז אין עבודות, ואין שיוך למפעל.

create table if not exists connector_enrollments (
  id text primary key,
  code_hash text not null unique,
  token_hash text not null unique,
  computer text not null default '',
  version text not null default '',
  shared text not null default '[]',
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_seen timestamptz,
  claimed_at timestamptz,
  agent_id text not null default ''
);
create index if not exists connector_enrollments_open on connector_enrollments (expires_at) where claimed_at is null;

alter table print_agents add column if not exists partner_id text not null default '';
create index if not exists print_agents_partner on print_agents (plant_id, partner_id);

alter table printers add column if not exists partner_id text not null default '';
create index if not exists printers_remote_agent on printers (agent_id) where partner_id <> '';
