-- קליטת ההזמנות היא לטיוטות (בעלים, הבעלים 26.11.2026: "קליטת ההזמנות היא לטיוטות, תהליך הלמידה הוא ההבדל בין הטיוטה לבין מה שנפתח בפועל.
-- אתה לא צריך צל, אתה צריך לשים בטיוטות כל הזמנה"). אין שלב צל כתנאי: המצבים של הקליטה דולקים כברירת מחדל.
-- 1. ברירת המחדל של חמשת המתגים: on (ותיעוד הזמנות שהוקלדו ביד: true). המתגים עצמם נשארים במסך; הבעלים יכול להוריד כל אחד.
-- 2. מפעלים קיימים שאינם מפעל ניסיון: מה ש"כבוי" עובר ל"פעיל". מה שעומד על "צל" נשאר (מישהו בחר בו). אי אפשר לדעת מהטבלה אם "כבוי"
--    נבחר בכוונה או שהוא ברירת המחדל הישנה: כל "כבוי" עובר, לפי ההחלטה. מפעלי ניסיון (trial_plants) נשארים כבויים.
-- מוסיף בלבד: אין עמודה או טבלה חדשה, ושום שורה לא נמחקת. שורות שמתעדכנות: שורה אחת בטבלת plants לכל מפעל שאינו ניסיון ויש לו מתג כבוי.
alter table plants alter column intake_auto_triage set default 'on';
alter table plants alter column intake_rules_mode set default 'on';
alter table plants alter column intake_item_memory set default 'on';
alter table plants alter column intake_model_choice set default 'on';
alter table plants alter column intake_learning_capture set default true;

update plants p set
  intake_auto_triage = case when p.intake_auto_triage = 'off' then 'on' else p.intake_auto_triage end,
  intake_rules_mode = case when p.intake_rules_mode = 'off' then 'on' else p.intake_rules_mode end,
  intake_item_memory = case when p.intake_item_memory = 'off' then 'on' else p.intake_item_memory end,
  intake_model_choice = case when p.intake_model_choice = 'off' then 'on' else p.intake_model_choice end,
  intake_learning_capture = true
where not exists (select 1 from trial_plants t where t.plant_id = p.id)
  and (p.intake_auto_triage = 'off' or p.intake_rules_mode = 'off' or p.intake_item_memory = 'off' or p.intake_model_choice = 'off' or p.intake_learning_capture = false);
