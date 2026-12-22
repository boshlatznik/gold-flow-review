-- מחסן מבלטים: DOT הוא המבלט הפיזי בשטאנץ (לא מק״ט ולא לקוח). רשומה אחת לכל DOT במפעל;
-- הפקעות מקושרות אליו לפי ה־DOT שבמאפייני השטאנץ שלהן.
create table if not exists dies (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  dot text not null,
  -- המספר המנורמל (אותיות גדולות, בלי רווחים, בלי "DOT" בתחילת מספר) — אותו מבלט משני המקורות
  dot_key text not null,
  -- stock = במלאי, machine = במכונה, ordered = הוזמן, repair = ממתין לתיקון, scrapped = נזרק
  status text not null default 'stock',
  location text not null default '',
  -- פירוק: 'כן' / 'לא' / '' (לא ידוע)
  strip text not null default '',
  arrived_on date,
  -- מהמערכת הישנה (סיכום שהסוכן שולח): פקעות, שימוש אחרון, לקוח אחרון, גיליונות
  legacy_jobs integer not null default 0,
  legacy_last_used date,
  legacy_first_used date,
  legacy_customer text not null default '',
  legacy_sheets bigint not null default 0,
  legacy_history boolean not null default false,
  -- חידוש סכינים: מונה הגיליונות לסף מתאפס מכאן (סך הגיליונות ברגע החידוש)
  knives_at timestamptz,
  knives_base bigint not null default 0,
  -- הוזמן מבלט חדש עבור פקע (רשימת "ממתין למבלט")
  ordered_for text,
  note text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (plant_id, dot_key)
);
create index if not exists dies_plant_status_idx on dies (plant_id, status);

-- היסטוריה של כל מבלט: שינוי סטטוס, זריקה, החזרה, הזמנה, קישור, חידוש סכינים
create table if not exists die_events (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  die_id text not null references dies(id) on delete cascade,
  kind text not null,
  note text not null default '',
  actor_id text,
  at timestamptz not null default now()
);
create index if not exists die_events_die_idx on die_events (die_id, at);

-- גיליונות שנחתכו במבלט במערכת החדשה (סיום שלב שטאנץ / משטח מהשטאנץ). תנועה שבוטלה לא נספרת
create table if not exists die_cuts (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  dot_key text not null,
  work_order_id text not null,
  movement_id text,
  sheets bigint not null,
  at timestamptz not null default now()
);
create index if not exists die_cuts_key_idx on die_cuts (plant_id, dot_key);

-- סף גיליונות לבדיקה / חידוש סכינים (לא לזריקה)
alter table plants add column if not exists die_sheet_limit integer not null default 500000;
