-- תעודות משלוח והזמנות לא הולכות לאיבוד (בעלים 1.11.2026: "אם אין אף מדפסת זמינה אתה תשמור את קובץ ההדפסה בהמתנה עד שתתחבר מדפסת - אסור לאבד את קובצי המקור של תעודות משלוח / הזמנות").
-- keep: עבודה שנשמרת עד שהיא מודפסת. שלט או תווית ממשיכים לפוג אחרי רבע שעה, כי הודפסו פעם ברגע לא צפוי.
alter table print_jobs add column if not exists keep boolean not null default false;
create index if not exists print_jobs_keep_idx on print_jobs (plant_id, created_at) where keep and status in ('queued', 'printing', 'failed');
