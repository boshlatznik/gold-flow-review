-- מעבר שני (Rework): אותה תחנה מופיעה שוב בניתוב של פקע, אחרי שכבר עברה בה.
-- rework = true במעבר החוזר. הסדר נקבע לפי seq כמו בכל שלב; הפקע עוברת מתחנה לתחנה כרגיל.
alter table route_steps add column if not exists rework boolean not null default false;
