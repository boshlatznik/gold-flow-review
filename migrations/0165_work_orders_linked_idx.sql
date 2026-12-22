-- מסך השאילתא: סוג הפקע מחפש מי מקושר אליה (lookup.ts KIND_SQL). בלי אינדקס זו סריקה של כל הטבלה לכל שורה שמגיעה לשם.
-- רגיל ולא חלקי (where linked <> ''): c.linked = w.wo_no לא מוכיח את התנאי, והמתכנן מתעלם מאינדקס חלקי.
create index if not exists work_orders_linked_idx on work_orders (plant_id, linked);
