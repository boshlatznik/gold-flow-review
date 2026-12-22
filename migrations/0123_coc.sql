-- תעודת התאמה ומפרט מוצר (C.O.C, בעלים 25.10.2026 — docs/coc.md)
-- חתימה מכרטיס העובד (תמונה, data URL) וחותמת המפעל (תמונה אחת, הבעלים קובע)
alter table members add column if not exists signature_image text not null default '';
alter table plants add column if not exists stamp_image text not null default '';

-- מה שנקרא ואושר פעם אחת לא נשאל שוב:
--   kind 'spec' — מפרט הקרטון של יצרן, לפי יצרן + חומר + גרם (key = "<maker>|<material>|<gsm>")
--   kind 'fsc'  — אישורי FSC של יצרן (key = makerKey)
--   kind 'item' — לפריט: יצרן הקרטון, ספק הגלי ותעודתו, משקל יחידה, שרטוט שהועלה (key = code_key של המק״ט)
create table if not exists coc_facts (
  plant_id text not null references plants(id) on delete cascade,
  kind text not null check (kind in ('spec', 'fsc', 'item')),
  key text not null,
  data jsonb not null default '{}'::jsonb,
  saved_by text not null default '',
  saved_at timestamptz not null default now(),
  primary key (plant_id, kind, key)
);

-- תעודה שהונפקה: מי, מתי, מהדורה והנתונים כפי שהודפסו. הנפקה חוזרת = מהדורה חדשה, הישנה נשארת
create table if not exists coc_issued (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  delivery_id text not null references deliveries(id) on delete cascade,
  job_no text not null,
  item_code text not null default '',
  edition integer not null,
  issued_by text not null,
  issued_by_name text not null default '',
  issued_at timestamptz not null default now(),
  data jsonb not null,
  unique (plant_id, delivery_id, job_no, edition)
);
create index if not exists coc_issued_delivery on coc_issued (delivery_id, job_no);
