-- כל תמחור בדף הסוכן הוא הצעת מחיר (בעלים, 23.10.2026: "כל תמחור שבוצע תשלח הפריסה והתחשיב אלי למייל ... ההצעה
-- תכנס גם לניהול ההצעות מחיר באתר"). pricing_id — מזהה התמחור שהדף שולח (קופסה אחת): שינוי באותה קופסה (כמויות,
-- גימורים, חומר) מעדכן את אותה הצעה, ושליחה ללקוח / בקשה למפעל ממשיכות אותה במקום לפתוח חדשה. priced_at — התמחור האחרון.
alter table agent_quotes add column if not exists pricing_id text not null default '';
alter table agent_quotes add column if not exists priced_at timestamptz;
create unique index if not exists agent_quotes_pricing on agent_quotes (link_id, pricing_id) where pricing_id <> '';
