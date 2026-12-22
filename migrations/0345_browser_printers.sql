-- הדפסה בלי תוכנה מותקנת (the owner 9.12): סוג מדפסת שמדפיס מחלון ההדפסה של הדפדפן, ליד הסוכן / השרת של היום.
-- print_kind: '' = סוכן ההדפסה / שרת (כמו היום, ברירת המחדל לכל מדפסת קיימת) · browser-a4 · a4-label-sheet · browser-roll
-- print_layout: תבנית הגיליון / הגליל (rules/browser-print.ts) · sheet_next: "להתחיל מתווית n" בגיליון, נזכר לכל מדפסת
-- תוספת בלבד: עמודות עם ברירת מחדל, בלי שינוי בשורה קיימת.
alter table printers add column if not exists print_kind text not null default '';
alter table printers add column if not exists print_layout jsonb not null default '{}'::jsonb;
alter table printers add column if not exists sheet_next integer not null default 1;
