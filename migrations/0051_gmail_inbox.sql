-- תיבת Gmail אחת שמרכזת הזמנות (IMAP + App Password). לא סורקים תיבות עובדים.
-- היא שורה ב־mailboxes עם source = 'gmail' (user_id = 'gmail' — אחת למפעל), כדי שההודעות, ההצעות ומסך "ממתין לאישור"
-- יהיו אותם אחד. סריקות Microsoft (Graph) עוברות רק על source = 'graph'.
alter table mailboxes add column if not exists source text not null default 'graph';
-- הסיסמה (App Password) מוצפנת AES-256-GCM. לא נכתבת ליומן ולא חוזרת למסך
alter table mailboxes add column if not exists secret_enc text not null default '';
-- משיכה: ההודעה האחרונה שנבדקה (UID של IMAP, תקף כל עוד UIDVALIDITY לא השתנה), מונים ומתי
alter table mailboxes add column if not exists last_uid bigint not null default 0;
alter table mailboxes add column if not exists uid_validity bigint not null default 0;
alter table mailboxes add column if not exists last_pull_at timestamptz;
alter table mailboxes add column if not exists pull_started_at timestamptz;
alter table mailboxes add column if not exists pulled_total integer not null default 0;
alter table mailboxes add column if not exists failed_total integer not null default 0;

-- קבצי ההודעה נשמרים בתור לפני שההודעה נמחקת מהתיבה (אחרי המחיקה אין מאיפה להביא אותם)
create table if not exists mail_files (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  message_id text not null references mail_messages(id) on delete cascade,
  name text not null default '',
  mime text not null default '',
  size integer not null default 0,
  data text not null,
  created_at timestamptz not null default now()
);
create index if not exists mail_files_msg_idx on mail_files (message_id);
-- נשארו עוד הודעות אחרי משיכה מלאה: המשיכה הבאה אחרי 2 דקות ולא אחרי שעה
alter table mailboxes add column if not exists pull_backlog boolean not null default false;
