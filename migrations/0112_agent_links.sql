-- דף התמחור לסוכן שטח (בעלים, 22.10.2026): "למי שיש לינק יכול לתמחר לעצמו". קישור = קוד גישה (נשמר רק הגיבוב שלו),
-- שם (הסוכן), מרווח על העלות (ברירת מחדל 10% — "מוצג עם +10% כרגע"), תוקף וביטול. המונים — הגבלה יומית לכל קישור
-- (זיהוי מתמונה עולה כסף בכל קריאה).
create table if not exists agent_links (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  token_hash text not null unique,
  name text not null,
  margin_pct numeric not null default 10,
  created_by text not null default '',
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  expires_at timestamptz,
  revoked_at timestamptz,
  last_used_at timestamptz
);
create index if not exists agent_links_plant on agent_links (plant_id, created_at desc);

create table if not exists agent_link_uses (
  link_id text not null references agent_links(id) on delete cascade,
  day date not null,
  kind text not null,
  count integer not null default 0,
  primary key (link_id, day, kind)
);

-- הצעה שנפתחה מהדף (בעלים, 22.10.2026: "הצעת מחיר… תוכל להשלח ללקוח דרך המייל כ PDF"): לאיזה קישור, ולאיזה מייל של
-- הלקוח היא נשלחת. השרת שולח את ה־PDF רק לכתובת שנרשמה כאן עם ההצעה — לא לכתובת שמגיעה בבקשת השליחה.
create table if not exists agent_quotes (
  quote_id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  link_id text not null references agent_links(id) on delete cascade,
  quote_no text not null,
  email text not null default '',
  created_at timestamptz not null default now(),
  mailed_at timestamptz
);
create index if not exists agent_quotes_link on agent_quotes (link_id, quote_no);
