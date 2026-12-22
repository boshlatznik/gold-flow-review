-- שינוי הזמנה שנפתחה (משתמש, 15.10.2026: "שינוי ההזמנה לא מאפשר להוסיף שורות, למחוק וכו'").
-- כמו במערכות ERP (SAP VA02, IFS, Infor): שורה שכבר יש לה המשך (פקע ברצפה, משלוח) לא נמחקת — היא מבוטלת עם סיבה
-- ונשארת בהזמנה; כל שמירה היא עדכון ממוספר (גרסה) עם רשימת השינויים, מי ומתי — יומן השינויים של ההזמנה.

alter table orders add column if not exists cancelled_at timestamptz;
alter table orders add column if not exists cancel_reason text not null default '';

create table if not exists order_changes (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  -- המספר הפנימי של ההזמנה (26/00014) — כל השורות שלה
  order_code text not null,
  -- עדכון 1, 2, 3 … (ההזמנה כפי שנפתחה = 0)
  revision integer not null,
  reason text not null default '',
  -- רשימת השינויים, שורה לכל שינוי ("245454 · כמות: 20,000 → 25,000")
  changes text not null default '[]',
  changed_by_name text not null default '',
  created_at timestamptz not null default now(),
  unique (plant_id, order_code, revision)
);

create index if not exists order_changes_code_idx on order_changes (plant_id, order_code);
