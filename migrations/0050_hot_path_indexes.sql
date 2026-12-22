-- אינדקסים לשאילתות שרצות בכל טעינת מסך:
-- • דיווחים לפי פקע (סיכון אספקה, שאילתא, מסך תחנה) — היה רק לפי שלב ומכונה
create index if not exists runs_wo_idx on runs (work_order_id);
-- • חלקי איחוד לפי הזמנה ולפי פקע בן (מסך הפתיחה בודק לכל שורה אם היא באיחוד)
create index if not exists wo_parts_order_idx on wo_parts (order_id);
create index if not exists wo_parts_child_idx on wo_parts (child_wo_id) where child_wo_id is not null;
-- • שורות תעודות לפי הזמנה (מלאי, שאילתא)
create index if not exists delivery_lines_order_idx on delivery_lines (order_id);
