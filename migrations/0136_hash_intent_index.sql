-- אינדקס הדוחות המוכרים (בעלים 1.11.2026: "אינדקס של דוחות מוכרים בכדי לקצר בעתיד את הבקשות החופשיות"): צורת בקשה שה־AI כבר
-- פתר נשמרת כאן כתבנית, כשהתאריך, הלקוח והפריט בה הם משתנים, ובפעם הבאה הדוח נפתח בלי AI. תוצאות ודוחות לא נשמרים כאן.
create table if not exists hash_intent_index (
  plant_id text not null references plants(id) on delete cascade,
  template text not null,
  report text not null,
  grp text,
  tab text,
  hits integer not null default 0,
  learned_at timestamptz not null default now(),
  last_used_at timestamptz,
  primary key (plant_id, template)
);
