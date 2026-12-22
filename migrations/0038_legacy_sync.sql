-- סנכרון רציף מהמערכת הישנה (Gold-server\SQLGOLD) לחדשה, בכיוון אחד: ישן → חדש.
-- הסוכן רץ ב־Gold-server (משימה מתוזמנת כ־GOLD) ושולח שינויים לכתובת /api/legacy-sync/ עם מפתח.

-- מצב הסנכרון למפעל. המפתח עצמו לא נשמר, רק ה־SHA-256 שלו (כמו סוכן ההדפסה).
--   mode: 'dry' — הרצה יבשה: מחשבים מה ייכנס/ייעצר ולא כותבים נתונים עסקיים. 'live' — כתיבה. 'off' — עצור.
create table if not exists legacy_sync (
  plant_id text primary key references plants(id) on delete cascade,
  token_hash text not null unique,
  mode text not null default 'dry',
  computer text not null default '',
  last_seen timestamptz,
  last_batch_at timestamptz,
  last_error text not null default '',
  last_report text not null default '{}',
  live_approved_by text not null default '',
  live_approved_at timestamptz,
  created_at timestamptz not null default now()
);

-- קשר שלא נמצא / ערך שאין לו מיפוי: נעצר לשאלה, לא נזרק. הרשומה שתלויה בו מחכה עד ההחלטה.
create table if not exists legacy_issues (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  kind text not null,
  old_value text not null,
  detail text not null default '',
  example text not null default '',
  waiting integer not null default 0,
  status text not null default 'open',
  created_at timestamptz not null default now(),
  resolved_at timestamptz,
  unique (plant_id, kind, old_value)
);

-- החלטה לכל ערך ישן (משתמש: עובד נוכחי / משתמש עבר; מכונה: מיפוי / הוספה / לא לייבא; תחנה; סטטוס).
create table if not exists legacy_decisions (
  plant_id text not null references plants(id) on delete cascade,
  kind text not null,
  old_value text not null,
  decision text not null,
  new_value text not null default '',
  decided_by text not null default '',
  decided_at timestamptz not null default now(),
  primary key (plant_id, kind, old_value)
);

-- פקע שמסונכרנת מהישנה. כל שינוי שנעשה בה במערכת החדשה מנתק אותה מהסנכרון (legacy_sync = false) מאותו רגע.
alter table work_orders add column if not exists legacy_sync boolean not null default false;
alter table work_orders add column if not exists legacy_synced_at timestamptz;

-- הסנכרון עצמו מסמן את הטרנזקציה שלו: set local nativ.legacy_sync = 'on'. כל שינוי אחר הוא עריכה במערכת החדשה.
create or replace function legacy_edit_in_new() returns boolean language sql stable as $$
  select coalesce(current_setting('nativ.legacy_sync', true), '') <> 'on'
$$;

-- עדכון של הפקע עצמה
create or replace function legacy_detach_wo() returns trigger language plpgsql as $$
begin
  if old.legacy_sync and new.legacy_sync and legacy_edit_in_new() then
    new.legacy_sync := false;
  end if;
  return new;
end $$;
drop trigger if exists legacy_detach_wo on work_orders;
create trigger legacy_detach_wo before update on work_orders for each row execute function legacy_detach_wo();

-- שינוי בטבלאות שתלויות בפקע (שלבים, ריצות, תנועה שאינה מהישנה) או בהזמנה שלה
create or replace function legacy_detach_related() returns trigger language plpgsql as $$
declare
  wo text;
  ord text;
begin
  if not legacy_edit_in_new() then
    return coalesce(new, old);
  end if;
  if tg_table_name = 'movements' then
    if new.kind = 'legacy' then return new; end if;
    wo := new.work_order_id;
  elsif tg_table_name = 'orders' then
    ord := coalesce(new.id, old.id);
  else
    wo := coalesce(new.work_order_id, old.work_order_id);
  end if;
  if wo is not null then
    update work_orders set legacy_sync = false where id = wo and legacy_sync;
  elsif ord is not null then
    update work_orders set legacy_sync = false where order_id = ord and legacy_sync;
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists legacy_detach_steps on route_steps;
create trigger legacy_detach_steps after insert or update or delete on route_steps for each row execute function legacy_detach_related();
drop trigger if exists legacy_detach_runs on runs;
create trigger legacy_detach_runs after insert or update or delete on runs for each row execute function legacy_detach_related();
drop trigger if exists legacy_detach_moves on movements;
create trigger legacy_detach_moves after insert on movements for each row execute function legacy_detach_related();
drop trigger if exists legacy_detach_orders on orders;
create trigger legacy_detach_orders after update on orders for each row execute function legacy_detach_related();

-- פקע שהסתיימה במערכת הישנה נחשבת כאילו נשלחה שם (אין עליה תעודה כאן): לא נכנסת לתור "ממתין למשלוח".
-- כמות שעומדת בתחנת "ממתין למשלוח" בישנה לא מסומנת כך, ונכנסת לתור.
alter table work_orders add column if not exists legacy_shipped boolean not null default false;

-- הרצה יבשה: מה כבר הגיע באותה ריצה (מק״טים), כדי לא לסמן פריט שעוד לא נכתב כ"חסר". מתאפס בתחילת כל ריצה.
create table if not exists legacy_dry_seen (
  plant_id text not null references plants(id) on delete cascade,
  kind text not null,
  value text not null,
  primary key (plant_id, kind, value)
);
