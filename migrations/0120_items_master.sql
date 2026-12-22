-- ניהול פריטים ומק״טים (בעלים 25.10.2026: "שלא יהיה מקט כפול, כל מקט עם התיאור שלו והפרטים שלו").
-- code_key: המק״ט בלי הבדלי אותיות גדולות/קטנות, רווחים, מקפים ונקודות (PAC16002-D2 = pac16002 d2). מחושב במסד,
-- כך שכל מי שכותב לטבלה (הזמנות, איחודים, צד B, סנכרון המערכת הישנה) מקבל אותו בלי שינוי קוד.
-- אין עדיין ייחודיות על code_key: כפילויות קיימות היו מפילות את המיגרציה. מק״ט חדש נבדק מולו בקוד, והכפילויות הקיימות
-- מוצגות בניהול הפריטים למיזוג.
alter table items add column if not exists code_key text generated always as (regexp_replace(lower(item_code), '[^a-z0-9א-ת]', '', 'g')) stored;
create index if not exists items_plant_key_idx on items (plant_id, code_key);

-- מק״ט הלקוח (למשל W-12) — נפרד מהמק״ט שלנו; סטטוס: prospect (מהצעה, עוד בלי הזמנה) / active / archived / merged
alter table items add column if not exists customer_code text not null default '';
alter table items add column if not exists status text not null default 'active';
alter table items add column if not exists merged_into text;
alter table items add column if not exists dot text not null default '';
alter table items add column if not exists notes text not null default '';
-- מאיפה נפתח: '' (קיים / ישן), manual, quote, order
alter table items add column if not exists origin text not null default '';
alter table items add column if not exists created_by text not null default '';
alter table items add column if not exists updated_at timestamptz not null default now();

-- היסטוריית שינויים בפריט (מי, מתי, מה)
create table if not exists item_changes (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  item_id text not null,
  at timestamptz not null default now(),
  by_user text not null default '',
  what text not null
);
create index if not exists item_changes_item_idx on item_changes (item_id, at);

-- מונה המק״טים החדשים: GL-00001, GL-00002…
alter table plant_counters add column if not exists next_item integer not null default 1;
