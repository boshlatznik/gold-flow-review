-- הזמנת הצהריים גם בפקס, דרך סוכן ההדפסה ו"משרד ב" (בעלים 15.11.2026). רק מוסיף.

-- הגדרות הפקס בניהול → ארוחות. כבוי עד שמפעילים
alter table meal_settings add column if not exists fax_enabled boolean not null default false;
alter table meal_settings add column if not exists fax_number text not null default '';
-- קידומת יציאה מהקו של המפעל (למשל 0 או 9), ריקה כברירת מחדל
alter table meal_settings add column if not exists fax_prefix text not null default '';
-- המדפסת (printers.id). ריק = "משרד ב" (rules/order-form.orderPrinter)
alter table meal_settings add column if not exists fax_printer_id text not null default '';
-- שורות PJL לפקס של Lexmark, אחת בכל שורה, {number} = המספר לחיוג. ריק = ברירת המחדל שבקוד (rules/meal-fax.ts).
-- נשמר בהגדרות כדי שאפשר יהיה לתקן אחרי הבדיקה בלי גרסת סוכן חדשה
alter table meal_settings add column if not exists fax_pjl text not null default '';

-- עבודה בתור שמחכה עד זמן מסוים (ניסיון חוזר בעוד 3 דקות), ועבודה שפג תוקפה בזמן משלה (פקס — לא 15 דקות)
alter table print_jobs add column if not exists not_before timestamptz;
alter table print_jobs add column if not exists expires_at timestamptz;

-- יומן הפקסים: שורה לכל שליחה (כולל ניסיונות חוזרים שלה). kind: order / test / probe
create table if not exists meal_fax_log (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  day date not null,
  kind text not null default 'order',
  number text not null default '',
  status text not null default 'queued',
  pages integer not null default 0,
  attempts integer not null default 0,
  error text not null default '',
  detail text not null default '',
  job_id text not null default '',
  dry_run boolean not null default false,
  requested_by text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists meal_fax_log_day_idx on meal_fax_log (plant_id, day, created_at desc);
