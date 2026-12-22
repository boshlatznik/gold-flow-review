-- יחידת מידה של פריט (ייבוא ההתקנה, 10.12.2026): "יח׳" / "ק״ג" / "גיליון" כמו שהייתה במערכת הקודמת. תוספת בלבד; ריק = לא נקבעה.
alter table items add column if not exists unit text not null default '';
