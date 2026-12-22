-- סוג הנייר של כל מדפסת: label = מדבקות 62 מ״מ (Brother QL, שליחה ל־IP), a4 = דף רגיל דרך Windows במחשב הסוכן.
-- ברירת מחדל: Brother / "מדבקות" בשם = מדבקות; כל השאר A4. משנים בניהול ← מדפסות.
alter table printers add column if not exists paper text not null default '';
update printers set paper = case
  when name like '%מדבקות%' or model ilike '%brother%' or model ilike '%ql-%' or queue_name ilike '%brother%' then 'label'
  else 'a4' end
where paper = '';
