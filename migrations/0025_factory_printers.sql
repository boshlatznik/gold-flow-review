-- המדפסות של המפעל, לפי הרשימה במערכת הקיימת (Pisga PLMS · רשימת מדפסות).
-- רק הן פעילות. שם במסך = "שם תצוגה" במערכת הקיימת, model = "שם מלא" שם.
-- כתובת (queue_name): IP = שליחה גולמית (מדבקות Brother), win:<שם> = מדפסת Windows במחשב של סוכן ההדפסה (שילוט A4).
-- שתי מדפסות ה־HP: השיוך הדבקה/עובד זמני, ומחליפים אותו במסך ניהול ← מדפסות אם צריך.

-- מה הסוכן מצא ברשת (לעזרה בשיוך כתובות), בלי להוסיף מדפסות לבד
alter table print_agents add column if not exists discovered text not null default '[]';

insert into printers (id, plant_id, name, queue_name, location, model, active)
select p.id || '-pr-' || x.key, p.id, x.name, x.queue, x.location, x.model, true
from plants p
cross join (values
  ('brother-office', 'מדפסת מדבקות משרד', '10.20.30.252', 'מדבקות · משרד', 'Brother-Office'),
  ('brother-levana', 'מדפסת מדבקות לבנה', '10.20.30.251', 'מדבקות · לבנה', 'Brother - Levana'),
  ('hp-glue', 'מדפסת הדבקה', 'win:NPIAE2915 (HP LaserJet M402n)', 'שילוט · הדבקה', 'M402n_glue'),
  ('hp-tamir', 'מדפסת עובד', 'win:NPI0FA5AC (HP LaserJet M402n)', 'שילוט · עובד', 'M402n'),
  ('lexmark-gil', 'מדפסת משרד ב', 'win:ET0021B719BD7E-2', 'שילוט · משרד ב', 'ET0021B719BD7E'),
  ('canon-hakama', 'מדפסת הקמה', '10.20.30.92', 'שילוט · הקמה', 'LBP211/212'),
  ('oki-zoran', 'מדפסת עובד ב', 'OKI_TAMIR', 'שילוט · כבויה, בלי כתובת', 'OKI_TAMIR')
) as x(key, name, queue, location, model)
on conflict (plant_id, queue_name) do update
  set name = excluded.name, location = excluded.location, model = excluded.model, active = true;

-- כל השאר לא פעילות
update printers set active = false
where queue_name not in (
  '10.20.30.252', '10.20.30.251',
  'win:NPIAE2915 (HP LaserJet M402n)', 'win:NPI0FA5AC (HP LaserJet M402n)',
  'win:ET0021B719BD7E-2', '10.20.30.92', 'OKI_TAMIR'
);
delete from station_printers where printer_id in (select id from printers where active = false);

-- תחנת ההדבקה מדפיסה שילוט למדפסת ההדבקה
insert into station_printers (plant_id, center_id, printer_id)
select plant_id, 'glue', id from printers where queue_name = 'win:NPIAE2915 (HP LaserJet M402n)'
on conflict (plant_id, center_id) do update set printer_id = excluded.printer_id;
