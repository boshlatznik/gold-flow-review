-- רכש, חלק 1 (בעלים 16.11.2026: "ב. להתחיל לבנות את חלק 1"): סטטוס לכל בקשת חומר עזר, ושיוך להזמנת רכש בחשבשבת.
-- בלי שום השפעה החוצה: לא נכתב כלום לחשבשבת ולא יוצא מייל לספק. הסוכן בשרת קורא הזמנות רכש ות.מ. רכש (קריאה בלבד),
-- ו־GOLD FLOW מציע שיוך לבקשות פתוחות. אדם מאשר את השיוך. משם הסטטוס מתעדכן לבד: הוזמן → הגיע חלקית → הגיע.
--
-- status: open = ממתינה להזמנה · ordered = הוזמנה אחרי הבקשה · already = כבר הייתה הזמנה פתוחה לפני הבקשה
--         partial = הגיע חלק · arrived = הגיע הכל · short = ההזמנה נסגרה עם פחות ממה שהוזמן · not_needed = לא צריך
-- po_*: מה שנקרא מהשורה בהזמנה (מספר, תאריך, צפי, כמות, כמה נקלט). ספק ומחיר לא נשמרים כאן: הם רק למסך "רכש היום".
alter table material_requests add column if not exists status text not null default 'open';
alter table material_requests add column if not exists status_at timestamptz;
alter table material_requests add column if not exists status_by text;
alter table material_requests add column if not exists status_by_name text not null default '';
alter table material_requests add column if not exists status_note text not null default '';
alter table material_requests add column if not exists po_line_id bigint;
alter table material_requests add column if not exists po_doc_id bigint;
alter table material_requests add column if not exists po_number bigint;
alter table material_requests add column if not exists po_date date;
alter table material_requests add column if not exists po_due date;
alter table material_requests add column if not exists po_qty numeric;
alter table material_requests add column if not exists po_received numeric;
-- מאיפה הבקשה הגיעה (station בינתיים; job ו־office בחלקים הבאים) ומספר הפקע מוקפא (פקע שנמחק לא לוקח את הבקשה איתו)
alter table material_requests add column if not exists source text not null default 'station';
alter table material_requests add column if not exists job_no text not null default '';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'material_requests_status_check') then
    alter table material_requests add constraint material_requests_status_check
      check (status in ('open', 'ordered', 'already', 'partial', 'arrived', 'short', 'not_needed'));
  end if;
end $$;

create index if not exists material_requests_status_idx on material_requests (plant_id, status, created_at desc);
create index if not exists material_requests_po_line_idx on material_requests (plant_id, po_line_id) where po_line_id is not null;

-- יומן הבקשה: מי שינה מה ומתי. לא נערך ולא נמחק (טריגר), רק נוסף
create table if not exists material_request_events (
  id bigserial primary key,
  plant_id text not null references plants(id) on delete cascade,
  request_id text not null,
  at timestamptz not null default now(),
  by_id text,
  by_name text not null default '',
  action text not null,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists material_request_events_req_idx on material_request_events (plant_id, request_id, at);

create or replace function material_request_events_append_only() returns trigger language plpgsql as $$
begin
  raise exception 'material_request_events: append only';
end $$;

drop trigger if exists material_request_events_no_change on material_request_events;
create trigger material_request_events_no_change before update or delete on material_request_events
  for each row execute function material_request_events_append_only();

-- הרשימה האחרונה שהסוכן החזיר (שורות הזמנות רכש): שורה אחת למפעל. ממנה מאמתים שיוך שנבחר במסך
create table if not exists purchase_snapshot (
  plant_id text primary key references plants(id) on delete cascade,
  at timestamptz not null default now(),
  lines jsonb not null default '[]'::jsonb
);

-- "לא קשור": הצעת שיוך שנדחתה (request_id) או הזמנה שירדה מ"נמצא בחשבשבת בלי בקשה" (request_id ריק)
create table if not exists purchase_dismissed (
  plant_id text not null references plants(id) on delete cascade,
  line_id bigint not null,
  request_id text not null default '',
  by_id text,
  at timestamptz not null default now(),
  primary key (plant_id, line_id, request_id)
);
