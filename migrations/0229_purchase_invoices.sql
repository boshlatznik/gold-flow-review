-- מודול הרכש, חלקים 6–7 (בעלים 17.11.2026: "תתכנן לפרטי פרטים תבנה ובסיום תעלה הכל").
-- 6: תעודת ספק וחשבונית ספק "בצילום או סריקה וניתוח אוטומטי וקליטה" (בעלים 16.11); "חשבונית ספק מקושרת אצלי לתעודת משלוח ספק
--    או רק חשבונית לבד" (בעלים 12.11); סגירת יתרה באישור. 7: טיוטת הזמנה לקבלן משנה כשעבודה עוברת אליו, מחירון ספק לפעולה.

-- מה ה־AI קרא מתעודת הספק בזמן הקבלה (הצעה בלבד — המחסנאי מאשר את הכמויות)
alter table purchase_receipts add column if not exists note_read jsonb;
alter table purchase_receipts add column if not exists note_warn text not null default '';
-- הכמות שכתובה בתעודה לשורה; ושורת הקבלה בחשבשבת (StockMoves.ID) אחרי שנמצאה — הבסיס לחשבונית שמקושרת לתעודה
alter table purchase_receipt_lines add column if not exists note_qty numeric;
alter table purchase_receipt_lines add column if not exists hash_line_id bigint;

-- הקריאה האחרונה מחשבשבת שומרת גם את ת.מ. רכש ואת חשבוניות הרכש (להתאמת חשבונית ספק)
alter table purchase_snapshot add column if not exists receipts jsonb not null default '[]'::jsonb;
alter table purchase_snapshot add column if not exists invoices jsonb not null default '[]'::jsonb;

-- חשבונית ספק. number שלנו למעקב: שנה + 4 + מונה (26400001, מוצג 26/I00001). בחשבשבת המסמך נקלט במספר של הספק (invoice_number)
create table if not exists purchase_invoices (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  number bigint not null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'cancelled')),
  -- notes = מקושרת לתעודות (ת.מ. רכש), order = חשבונית לבד על שורות ההזמנה
  kind text not null default 'notes' check (kind in ('notes', 'order')),
  supplier_key text not null default '',
  supplier_name text not null default '',
  supplier_tax_id text not null default '',
  invoice_number text not null default '',
  invoice_date date,
  allocation text not null default '',
  currency text not null default 'ש"ח',
  subtotal numeric not null default 0,
  vat numeric not null default 0,
  total numeric not null default 0,
  note_refs text not null default '',
  order_refs text not null default '',
  note text not null default '',
  file text not null default '',
  file_name text not null default '',
  read jsonb,
  read_how text not null default '',
  created_by text,
  created_by_name text not null default '',
  created_at timestamptz not null default now(),
  approved_by_name text not null default '',
  approved_at timestamptz,
  hash_state text not null default '' check (hash_state in ('', 'file', 'verified', 'mismatch')),
  hash_diff text not null default '',
  hash_doc_id bigint,
  hash_checked_at timestamptz,
  file_at timestamptz,
  file_by_name text not null default ''
);
create unique index if not exists purchase_invoices_number_idx on purchase_invoices (plant_id, number);
create index if not exists purchase_invoices_recent_idx on purchase_invoices (plant_id, created_at desc);

create table if not exists purchase_invoice_lines (
  id text primary key,
  invoice_id text not null references purchase_invoices(id) on delete cascade,
  plant_id text not null references plants(id) on delete cascade,
  line_no integer not null,
  item_key text not null default '',
  item_name text not null default '',
  -- מה שכתוב בחשבונית (מק"ט / תיאור כמו שנקרא)
  read_text text not null default '',
  qty numeric not null default 0,
  price numeric not null default 0,
  unit text not null default '',
  -- הבסיס בחשבשבת: שורת ת.מ. רכש (receipt) או שורת הזמנה (order). StockMoves.ID → שורה 61, מספר השורה → שורה 55
  base_kind text not null default '' check (base_kind in ('', 'receipt', 'order')),
  base_line_id bigint,
  base_line_no integer,
  base_doc_number bigint,
  base_qty numeric,
  base_price numeric,
  base_currency text not null default ''
);
create index if not exists purchase_invoice_lines_idx on purchase_invoice_lines (invoice_id, line_no);

create table if not exists purchase_invoice_counters (
  plant_id text not null references plants(id) on delete cascade,
  year integer not null,
  last bigint not null default 0,
  primary key (plant_id, year)
);

-- סגירת יתרה בשורת הזמנה (הספק לא ישלים): בקשה → אישור בעלים / אדמיניסטרציה → GOLD FLOW מתייחס לשורה כסגורה,
-- והמשרד סוגר בחשבשבת ידנית (אין לזה קוד במפרט הקובץ). done = הקריאה החוזרת ראתה שהיתרה נסגרה שם
create table if not exists purchase_closures (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  base_line_id bigint not null,
  po_number bigint,
  supplier_key text not null default '',
  supplier_name text not null default '',
  item_key text not null default '',
  item_name text not null default '',
  open_qty numeric not null default 0,
  reason text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'done')),
  requested_by text,
  requested_by_name text not null default '',
  requested_at timestamptz not null default now(),
  decided_by_name text not null default '',
  decided_at timestamptz,
  done_at timestamptz
);
create index if not exists purchase_closures_idx on purchase_closures (plant_id, status, requested_at desc);
create unique index if not exists purchase_closures_open_idx on purchase_closures (plant_id, base_line_id) where status in ('pending', 'approved');

-- חלק 7: מחירון קבלני משנה — ספק חיצוני (partners) × שלב (center). המפתח בחשבשבת ומק"ט השירות לשורת ההזמנה
create table if not exists purchase_subcontract_prices (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  partner_id text not null,
  center_id text not null,
  supplier_key text not null default '',
  supplier_name text not null default '',
  item_key text not null default '',
  item_name text not null default '',
  -- unit = ליחידה, thousand = לאלף יחידות, sheet = לגיליון
  basis text not null default 'unit' check (basis in ('unit', 'thousand', 'sheet')),
  price numeric not null default 0,
  currency text not null default 'ש"ח',
  active boolean not null default true,
  updated_by_name text not null default '',
  updated_at timestamptz not null default now()
);
create unique index if not exists purchase_subcontract_prices_idx on purchase_subcontract_prices (plant_id, partner_id, center_id);

-- כל פקע ושלב נכנסים לטיוטה פעם אחת (גם אחרי ביטול והחזרה)
create table if not exists purchase_subcontract_jobs (
  plant_id text not null references plants(id) on delete cascade,
  wo_id text not null,
  step_id text not null,
  order_id text not null,
  line_id text not null,
  created_at timestamptz not null default now(),
  primary key (plant_id, wo_id, step_id)
);

-- טיוטה שנפתחה לבד (קבלן משנה): '' = ידנית
alter table purchase_orders add column if not exists auto text not null default '';
