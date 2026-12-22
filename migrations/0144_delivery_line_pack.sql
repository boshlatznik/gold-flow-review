-- פירוט הקרטונים של כל שורת תעודה (בעלים 2.11.2026: "הפירוט צריך להופיע צמוד לפריט - תעודה יכולה להכיל מספר פריטים - עם גורמי אירוז שונים").
-- per_carton = יח׳ בקרטון של השורה (0 = לא ידוע). pack_split = מה שמודפס, למשל "102*320 + 1*230" ('' = אין פירוט מדויק).
-- pack_by_line = האריזה נרשמה לשורה: משטחים וקרטונים מודפסים ליד הפריט ולא מסוכמים בין שורות (בעלים 2.11).
-- תעודות קיימות (false) לא משתנות ומודפסות כמו שהיו (בעלים: "לא לגעת").
alter table delivery_lines add column if not exists per_carton integer not null default 0;
alter table delivery_lines add column if not exists pack_split text not null default '';
alter table delivery_lines add column if not exists pack_by_line boolean not null default false;
