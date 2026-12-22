-- מיועד לזריקה (משתמש, 19.10.2026: "תכניס אותם למיועדים לזריקה"): סימון שנשמר — המבלט עדיין לא נזרק,
-- אבל מופיע ברשימת הזריקה בכל תקופה, עד שזורקים אותו בפועל או מבטלים את הייעוד
alter table dies add column if not exists scrap_planned_at timestamptz;
alter table dies add column if not exists scrap_planned_note text not null default '';
