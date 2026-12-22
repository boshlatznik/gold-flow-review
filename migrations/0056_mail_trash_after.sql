-- מייל שנקלט נשאר ב־Gmail (עם התווית "נקלט") שבוע, ורק אז עובר לאשפה
alter table mail_messages add column if not exists trash_after timestamptz;
alter table mail_messages add column if not exists trashed_at timestamptz;
create index if not exists mail_messages_trash_idx on mail_messages (mailbox_id, trash_after) where trashed_at is null and trash_after is not null;
