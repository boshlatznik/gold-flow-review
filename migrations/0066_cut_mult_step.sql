-- ניתוב: באיזה מעבר בחיתוך הכמות מוכפלת בחיתוך (כמו "כאן הפיצול" בשטאנץ). בלי סימון — המעבר הראשון בחיתוך, כמו קודם.
alter table route_steps add column if not exists cut_mult boolean not null default false;
