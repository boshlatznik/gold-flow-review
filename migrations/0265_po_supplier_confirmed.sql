-- מודול הרכש: תאריך שאישר הספק (החלטת מנהל הפיתוח, 22.11.2026). תאריך האספקה שבהזמנה נשאר חובה ולא משתנה, וקובץ חשבשבת לא משתנה.
-- כשיש תאריך שאישר הספק, איחור הספק ב"רכש היום" ובמסך התחנה נמדד מולו (זו ההתחייבות שלו) והמבוקש נשאר מוצג לידו;
-- בלי תאריך — האיחור נמדד כמו קודם. נקבע ומתבטל בהזמנה מאושרת בלי אישור מחדש ובלי גרסה חדשה; מי ומתי נשמרים, וכל שינוי נרשם ביומן ההזמנה.
alter table purchase_orders add column if not exists supplier_date date;
alter table purchase_orders add column if not exists supplier_date_by text not null default '';
alter table purchase_orders add column if not exists supplier_date_at timestamptz;
