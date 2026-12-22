-- מסכי התחנות בישנה (להשוואה תחנה מול תחנה): legacy_screens עם screen = 'station:<שם התחנה>' — פקע שמוצגת היום בתחנה
-- (OpenSteps של הסוכן). qty — הכמות בפקע בישנה (RequestedQty), כדי להראות פער כמות גם כשהפקע באותה תחנה.
alter table legacy_screens add column if not exists qty numeric;

-- פקעות לבקש מהישנה עכשיו (לא מחכים לריצה הלילית): הסוכן מקבל את הרשימה ב־hello ושולח אותן בריצה הבאה; נמחקות כשהגיעו
create table if not exists legacy_refresh (
  plant_id text not null references plants(id) on delete cascade,
  poid text not null,
  reason text not null default '',
  requested_by text not null default '',
  requested_at timestamptz not null default now(),
  primary key (plant_id, poid)
);

-- פער שהמנהל החליט להשאיר כמו בחדשה — לא מוצג שוב כפער (ref: מספר ישן או מזהה הפקע בחדשה)
create table if not exists legacy_keep (
  plant_id text not null references plants(id) on delete cascade,
  ref text not null,
  note text not null default '',
  kept_by text not null default '',
  kept_at timestamptz not null default now(),
  primary key (plant_id, ref)
);
