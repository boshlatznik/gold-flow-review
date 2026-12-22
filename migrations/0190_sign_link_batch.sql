-- קישור חתימה אחד לכמה תעודות (בעלים 12.11.2026: "לינק לחתימה במייל ללקוח עם התעודות. ניתן לחתום אחת אחת, או על כולן יחד"). רק מוסיף.
-- שורה לכל תעודה כמו היום (token_hash משלה, נשרפת בחתימה שלה); batch_hash = ה־hash של הקישור המשותף שנשלח במייל. '' = קישור של תעודה אחת
alter table delivery_sign_links add column if not exists batch_hash text not null default '';
create index if not exists delivery_sign_links_batch_idx on delivery_sign_links (batch_hash) where batch_hash <> '';
