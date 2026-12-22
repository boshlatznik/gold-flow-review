-- מודול הרכש, חלק 5 (בעלים 17.11.2026: "כרגע לבנות את מודול הזמנת הרכש לספק"): קבלת סחורה בטלפון.
-- בעלים 12.11: "תמונה שהמחסנאי קולט דרך הטלפון בודק אחד מול השני"; ת.מ. רכש לחשבשבת "אוטומטי" אחרי שהמחסנאי מאשר.
-- המחסנאי (אמג'ד) הוא משתמש של הספק החיצוני ג.ר — לכן ההרשאה היא סימון על המשתמש, לא תפקיד.

-- הרשאות של מודולים לאדם (src/modules/registry.ts grants): "purchasing.receive" = מחסנאי. נפתחות רק כשהמודול דולק במפעל
create table if not exists member_grants (
  plant_id text not null references plants(id) on delete cascade,
  user_id text not null,
  grant_id text not null,
  created_at timestamptz not null default now(),
  by_name text not null default '',
  primary key (plant_id, user_id, grant_id)
);

-- קבלה: מה הגיע מהספק מול הזמנה בחשבשבת. number בטווח שלנו: שנה + 3 + מונה (26300001, מוצג 26/K00001) — מספר ה־ת.מ. רכש בקובץ
create table if not exists purchase_receipts (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  number bigint not null,
  status text not null default 'approved' check (status in ('approved', 'cancelled')),
  supplier_key text not null default '',
  supplier_name text not null default '',
  po_number bigint,
  po_doc_id bigint,
  -- מספר תעודת המשלוח של הספק, ומה שצולם
  note_number text not null default '',
  photo text not null default '',
  note text not null default '',
  received_by text,
  received_by_name text not null default '',
  received_at timestamptz not null default now(),
  -- חשבשבת: '' / file (ירד קובץ) / verified / mismatch
  hash_state text not null default '' check (hash_state in ('', 'file', 'verified', 'mismatch')),
  hash_diff text not null default '',
  hash_doc_id bigint,
  hash_checked_at timestamptz,
  file_at timestamptz,
  file_by_name text not null default ''
);
create unique index if not exists purchase_receipts_number_idx on purchase_receipts (plant_id, number);
create index if not exists purchase_receipts_recent_idx on purchase_receipts (plant_id, received_at desc);

create table if not exists purchase_receipt_lines (
  id text primary key,
  receipt_id text not null references purchase_receipts(id) on delete cascade,
  plant_id text not null references plants(id) on delete cascade,
  line_no integer not null,
  -- השורה בהזמנה בחשבשבת: StockMoves.ID (שורה 61 בקובץ) ומספר השורה (שורה 55)
  base_line_id bigint not null,
  base_line_no integer not null,
  item_key text not null,
  item_name text not null default '',
  unit text not null default '',
  ordered numeric not null,
  open_before numeric not null,
  qty numeric not null,
  -- מההזמנה, לקובץ בלבד (המחסנאי לא רואה מחירים)
  price numeric not null default 0,
  currency text not null default ''
);
create index if not exists purchase_receipt_lines_idx on purchase_receipt_lines (receipt_id, line_no);
create index if not exists purchase_receipt_lines_base_idx on purchase_receipt_lines (plant_id, base_line_id);

create table if not exists purchase_receipt_counters (
  plant_id text not null references plants(id) on delete cascade,
  year integer not null,
  last bigint not null default 0,
  primary key (plant_id, year)
);
