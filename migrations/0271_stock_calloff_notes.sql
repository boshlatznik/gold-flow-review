set local lock_timeout = '5s';
-- 0271_stock_calloff_notes.sql — מחסן סופרמרקט, שלב ב׳: קישור משיכה ↔ תעודה (כמה תעודות למשיכה אחת, תעודה חלקית לא תוקעת אותה).
-- תוספתי בלבד. נמחק עם התעודה או עם המשיכה.
create table if not exists stock_calloff_notes (
  calloff_id text not null references stock_calloffs(id) on delete cascade,
  delivery_id text not null references deliveries(id) on delete cascade,
  plant_id text not null,
  qty integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (calloff_id, delivery_id)
);
create index if not exists stock_calloff_notes_delivery on stock_calloff_notes (delivery_id);

-- ההצעה הראשונה (אחרי הפריסה) מסומנת 'migration': אישור שלה נרשם כ־supply_mode_source='migration', ובעלים יכול להחזיר את כולן בלחיצה (§13)
alter table stock_mode_suggestions add column if not exists batch text not null default '';
