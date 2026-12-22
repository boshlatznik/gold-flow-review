-- קליטת תעודות משלוח של ספקים לכל חומר (CTO, הבעלים 30.11.2026: "קליטת תעודות משלוח ספק"). מודול הרכש (rules/note-memory.ts).
-- הזיכרון: לכל ספק (מפתח בחשבשבת) — השורה כפי שהיא כתובה בתעודה שלו (המק"ט שלו, ואם אין — השם) → המק"ט שלנו.
-- נלמד מכל קבלה שאושרה: שיוך שהמחסנאי / המשרד אישר = פגיעה; שיוך שתוקן = מחליף את מה שהיה. משמש לפני התאמת השם.
-- ואינדקסים לחסימת תעודה כפולה (ספק + מספר תעודה) — הבדיקה עצמה בקוד, כי כבר יש נתונים ישנים.
-- תוספתי בלבד. Down (ידני): drop table purchase_note_memory; drop index purchase_receipts_note_idx, paper_receipts_note_idx;
set local lock_timeout = '5s';

create table if not exists purchase_note_memory (
  plant_id text not null references plants(id) on delete cascade,
  supplier_key text not null,
  doc_key text not null,
  doc_text text not null default '',
  item_key text not null,
  item_name text not null default '',
  hits integer not null default 0,
  corrections integer not null default 0,
  updated_at timestamptz not null default now(),
  updated_by_name text not null default '',
  primary key (plant_id, supplier_key, doc_key)
);

create index if not exists purchase_receipts_note_idx on purchase_receipts (plant_id, upper(supplier_key), note_number) where note_number <> '';
create index if not exists paper_receipts_note_idx on paper_receipts (plant_id, upper(supplier_key), note_number) where note_number <> '';
