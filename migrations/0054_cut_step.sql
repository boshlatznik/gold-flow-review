-- שלב החיתוך שבו הכמות הוכפלה בחיתוך (גיליון אחד → sheet_cut חלקים). null = עוד לא הוכפלה
alter table work_orders add column if not exists cut_step_id text;
