-- התפריט בשפת העובד (בעלים 12.11.2026: "תתרגם את כל האוכל... לפי שפת האפליקציה"). רק מוסיף.
-- names = { "en": "", "th": "", "hi": "" } — תרגום השם העברי. ריק = עוד לא תורגם (העובד רואה עברית). ההזמנה והמסעדה נשארות בעברית
alter table meal_categories add column if not exists names jsonb not null default '{}'::jsonb;
alter table meal_menu_items add column if not exists names jsonb not null default '{}'::jsonb;
