-- בעלים 3.11.2026, "חצ חום ארוך 615/715": "ליצור אינדקס שיעזור לך בחיפוש מהיר", "פרוטוקול בדיקה שיצליח להשתפר ולהשתמש פחות ופחות ב AI".
-- material_items — הפריטים שהוזמנו מספקים, כפי שהסוכן ענה. בקשה נבדקת קודם כאן, בלי לחכות לרשימה ובלי AI. הרכש האחרון של פריט נבדק מול הסוכן. listed_at: מתי הגיע ברשימה המלאה (שאלה על פריט אחד לא נחשבת).
-- material_lookup_log — כל איתור: באיזה שלב נמצא, כמה קריאות AI, ומה אדם תיקן אחר כך. ממנו נמדד כמה נשאר ל־AI (docs/gold-app/material-lookup-protocol.md).
create table if not exists material_items (
  plant_id text not null references plants(id) on delete cascade,
  item_key text not null,
  item_name text not null default '',
  last_order jsonb not null,
  seen_at timestamptz not null default now(),
  listed_at timestamptz,
  primary key (plant_id, item_key)
);

create table if not exists material_lookup_log (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  request_id text not null,
  name text not null default '',
  -- lock: אדם קבע · index: האינדקס המקומי · list: הרשימה מהסוכן · lead: הצעה ממה שכתוב, לבדיקה · match: התאמה מהתווית שננעלה · label: התווית מהצילום · ai: בחירה של AI · none: לא נמצא · failed: לא נבדק
  path text not null,
  status text not null,
  item_key text not null default '',
  ai_reads integer not null default 0,
  ai_picks integer not null default 0,
  searched integer not null default 0,
  ms integer not null default 0,
  corrected_key text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists material_lookup_log_recent on material_lookup_log (plant_id, created_at desc);
create index if not exists material_lookup_log_request on material_lookup_log (request_id);
