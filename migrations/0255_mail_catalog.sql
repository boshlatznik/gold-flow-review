-- קטלוג הדואר (בעלים 18.11.2026): כל מייל נקלט פעם אחת, ומנוע כללים אחד קובע מה הוא — הזמנת לקוח, עדכון הזמנה,
-- הזמנת רכש שלנו לספק, אישור ספק, גרפיקה, חשבונית / תעודת משלוח, הצעת מחיר, דוח הזמנות פתוחות, אחר.
-- שורה אחת לכל Message-ID במפעל: הקטגוריה, הכלל שקבע, ומה שחולץ מהמייל (facts) — כדי שכל חלק במערכת יקבל את הסוגים שלו
-- בלי לקרוא שוב את המייל. corrected: קטגוריה שתיקן אדם; היא שגוברת. src/lib/mes/mail/catalog.
create table if not exists mail_catalog (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  message_key text not null,
  from_address text not null default '',
  subject text not null default '',
  received_at timestamptz,
  category text not null,
  rule text not null default '',
  decided_by text not null default 'rule',
  reason text not null default '',
  partner_id text not null default '',
  partner_name text not null default '',
  facts jsonb not null default '{}'::jsonb,
  corrected text not null default '',
  corrected_by text not null default '',
  corrected_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plant_id, message_key)
);
create index if not exists mail_catalog_category_idx on mail_catalog (plant_id, category, created_at desc);
