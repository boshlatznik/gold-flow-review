-- הסנכרון מהמערכת הישנה מחפש מק״ט בלי תלות באותיות גדולות/קטנות (lower) — 1,000 פעמים באצווה. בלי אינדקס זו סריקה מלאה בכל פעם
create index if not exists items_plant_lower_code_idx on items (plant_id, lower(item_code));
