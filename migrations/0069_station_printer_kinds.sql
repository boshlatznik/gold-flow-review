-- לכל תחנה שתי ברירות מחדל נפרדות: מדפסת מדבקות (תווית מיכל) ומדפסת שילוט (A4 / שלט משטח).
-- עד עכשיו הייתה אחת: היא נשארת בסוג שלה — מדפסת מדבקות (Brother / "מדבקות") למדבקות, כל השאר לשילוט.
alter table station_printers add column if not exists kind text not null default 'sign';
update station_printers s set kind = 'label'
from printers p
where p.id = s.printer_id
  and (p.paper = 'label'
       or (coalesce(p.paper, '') = '' and (p.name like '%מדבקות%' or lower(coalesce(p.model, '') || ' ' || p.queue_name) ~ '(brother|ql-)')));
alter table station_printers drop constraint if exists station_printers_pkey;
alter table station_printers add primary key (plant_id, center_id, kind);
