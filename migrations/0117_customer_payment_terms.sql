-- תנאי תשלום בכרטיס הלקוח (בעלים, 25.10.2026): הצעת מחיר ללקוח קיים לוקחת אותם, אלא אם נבחר אחרת בהצעה
alter table customers add column if not exists payment_terms text not null default '';
