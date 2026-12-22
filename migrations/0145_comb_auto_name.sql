-- שם שהוקלד לפקע מאוחדת נשאר (בעלים 2.11.2026, COMB/0026: "שיניתי שם אך השם לא נקלט"): שיבוץ מקומות ויציאת חלק חישבו את השם מחדש ודרסו אותו.
-- נשמר השם האוטומטי האחרון. שם ששונה ממנו הוקלד, ולא נדרס.
alter table work_orders add column if not exists comb_auto_name text not null default '';

-- מה שכבר קיים: שם שמתחיל במק״ט הוא אוטומטי. אחר — הוקלד
update work_orders w set comb_auto_name = i.description
from items i
where i.plant_id = w.plant_id and i.item_code = w.comb_code and coalesce(w.comb_code, '') <> '' and i.description like w.comb_code || '%';
