-- אופן אספקה כברירת מחדל ברמת הלקוח (30.11.2026, "לקוח נהג: כל העבודות איסוף עצמי"): 'pickup' = כל הזמנה חדשה שלו נפתחת כאיסוף עצמי.
-- תוספת בלבד; ריק / 'delivery' = משלוח, כמו קודם.
alter table customers add column if not exists default_delivery_method text not null default 'delivery';
