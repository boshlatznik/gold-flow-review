-- פריסת הגיליון המאוחד: מקומות, גיליונות, מקומות ריקים, משבצת לכל מקום ויתרות.
-- נשמר בפקע הקומבינציה (JSON) כדי להציג את הפריסה בשאילתא. sheet_ups = מספר המקומות בגיליון (כולל ריקים).
alter table work_orders add column if not exists sheet_plan text not null default '';
