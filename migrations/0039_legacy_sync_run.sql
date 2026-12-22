-- סנכרון: רק ריצה אחת בכל רגע. הריצה האחרונה שהתחילה (first) היא הפעילה; אצוות מריצה ישנה נדחות.
alter table legacy_sync add column if not exists current_run text not null default '';
