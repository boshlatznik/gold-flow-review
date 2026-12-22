-- מלאי נייר וקליטת נייר במחסן, והזמנת נייר אוטומטית מתוך הפקע (הבעלים 30.11.2026: "צריך להמשיך לעבוד על אפליקציית המחסן והניהול.
-- קליטת נייר, הזמנה אוטומטית של חומרים מתוך הג'וב עצמו"). מודול הרכש (src/modules/purchasing, rules/paper.ts, server/paper.server.ts).
-- עד היום GOLD FLOW לא החזיק מלאי נייר (רק חשבשבת, בלי כמות בגיליונות / גודל / משקל): paper_moves הוא המלאי היחיד של נייר באתר.
-- תוספתי בלבד: טבלאות חדשות, ועמודה אחת עם ברירת מחדל null ל־purchase_lines. בלי update, בלי drop, בלי מילוי לאחור.
-- Down (ידני): drop table paper_need_links, paper_receipt_lines, paper_receipts, paper_moves; alter table purchase_lines drop column paper;
set local lock_timeout = '5s';

-- שורת נייר בהזמנת רכש: {material, gsm, w, l} (מ״מ). null = שורה שאינה נייר. הכמות בשורה בגיליונות (unit "גיליון"),
-- או בק״ג / טון כשהמנהל שינה את היחידה — ההמרה ב־rules/paper.ts
alter table purchase_lines add column if not exists paper jsonb;

-- תנועות המלאי, בגיליונות (חיובי = נכנס). המלאי = הסכום לפי מפתח הנייר (סוג · משקל · גודל, paperKey).
-- receipt = קליטה במחסן · issue = יצא לפקע בסיום שלב הנייר (פעם אחת לפקע) · count = ספירה (ההפרש מהמלאי שבמערכת)
create table if not exists paper_moves (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  at timestamptz not null default now(),
  kind text not null check (kind in ('receipt', 'issue', 'count')),
  paper_key text not null,
  material text not null default '',
  gsm numeric not null,
  width_mm numeric not null,
  length_mm numeric not null,
  sheets numeric not null,
  receipt_id text,
  wo_id text,
  note text not null default '',
  by_id text,
  by_name text not null default ''
);
create index if not exists paper_moves_key_idx on paper_moves (plant_id, paper_key);
create unique index if not exists paper_moves_issue_idx on paper_moves (plant_id, wo_id) where kind = 'issue';

-- קליטת נייר: מול הזמנת רכש של GOLD FLOW (po_id) או בלי הזמנה (without_po, מסומן ועובר למנהל). צילום תעודת הספק חובה
create table if not exists paper_receipts (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  po_id text,
  po_number bigint,
  without_po boolean not null default false,
  supplier_key text not null default '',
  supplier_name text not null default '',
  note_number text not null default '',
  photo text not null default '',
  note text not null default '',
  -- אזהרות (פער בכמות / גודל / משקל / סוג, או בלי הזמנה) — המנהל רואה ומסמן "נבדק"
  warn text not null default '',
  reviewed_at timestamptz,
  reviewed_by_name text not null default '',
  -- הקבלה לחשבשבת (purchase_receipts) כשההזמנה כבר נקראה משם, או למה לא
  hash_receipt_id text,
  hash_note text not null default '',
  received_by text,
  received_by_name text not null default '',
  received_at timestamptz not null default now()
);
create index if not exists paper_receipts_recent_idx on paper_receipts (plant_id, received_at desc);

create table if not exists paper_receipt_lines (
  id text primary key,
  receipt_id text not null references paper_receipts(id) on delete cascade,
  plant_id text not null references plants(id) on delete cascade,
  line_no integer not null,
  po_line_id text,
  paper_key text not null,
  material text not null default '',
  gsm numeric not null,
  width_mm numeric not null,
  length_mm numeric not null,
  -- מה שהמחסנאי הזין (גיליונות / ק״ג / טון) ומה שזה בגיליונות
  qty numeric not null,
  unit text not null check (unit in ('sheets', 'kg', 'ton')),
  sheets numeric not null,
  warn text not null default ''
);
create index if not exists paper_receipt_lines_idx on paper_receipt_lines (receipt_id, line_no);
create index if not exists paper_receipt_lines_po_idx on paper_receipt_lines (plant_id, po_line_id) where po_line_id is not null;

-- שורת טיוטה / הזמנה ← הפקעות שבשבילן היא נפתחה, וכמה גיליונות לכל פקע (בזמן העדכון האחרון)
create table if not exists paper_need_links (
  plant_id text not null references plants(id) on delete cascade,
  po_line_id text not null,
  wo_id text not null,
  sheets numeric not null,
  at timestamptz not null default now(),
  primary key (po_line_id, wo_id)
);
create index if not exists paper_need_links_wo_idx on paper_need_links (plant_id, wo_id);
