-- אותו מייל שהועבר מכמה תיבות (office, gil...) לתיבת ה־Gmail: מזוהה לפי התוכן ונקלט פעם אחת
alter table mail_messages add column if not exists content_key text not null default '';
create index if not exists mail_messages_content_key_idx on mail_messages (plant_id, content_key) where content_key <> '';
