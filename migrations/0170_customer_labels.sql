-- בעלים 6.11: לקוחות שמבקשים תווית מיכל בלי שם הלקוח, עם תיאור משלהם, לפעמים עם ברקוד משלהם.
-- תבנית לכל לקוח, או לפריט אחד שלו (item_code; ריק = כל הפריטים של הלקוח). data: JSON של התבנית (rules/custom-label.ts).
create table if not exists customer_labels (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  customer text not null,
  item_code text not null default '',
  data text not null,
  updated_by text not null default '',
  updated_at timestamptz not null default now(),
  unique (plant_id, customer, item_code)
);

-- כל מנת מדבקות שומרת את התבנית שהודפסה איתה, כך שהדפסה חוזרת נראית אותו דבר
alter table box_labels add column if not exists custom text;
