-- מודולים לכל מפעל (בעלים 16.11.2026: "זה הכל כמודול נפרד. בעתיד אני אמכור חלקים מהתוכנה"). src/modules/registry.ts.
-- שורה = מודול שהבעלים הדליק או כיבה במפעל. אין שורה = כבוי. מפעל חדש מתחיל בלי מודולים.
create table if not exists plant_modules (
  plant_id text not null references plants(id) on delete cascade,
  module_id text not null,
  enabled boolean not null default true,
  updated_at timestamptz not null default now(),
  updated_by text,
  updated_by_name text not null default '',
  primary key (plant_id, module_id)
);

-- רכש: דולק במפעל שכבר מחובר לחשבשבת (המפעל של הבעלים), לא במפעלי ניסיון
insert into plant_modules (plant_id, module_id, enabled, updated_by_name)
select h.plant_id, 'purchasing', true, 'מיגרציה 0216'
from hash_sync h
where not exists (select 1 from trial_plants t where t.plant_id = h.plant_id)
on conflict (plant_id, module_id) do nothing;
