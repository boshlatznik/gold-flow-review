-- שפת המסמכים של לקוח (משתמש, 20.10.2026: "וורסיה באנגלית שנבחרת עם פתיחת הלקוח וההזמנה, ונוסעת לכל אורך חיי
-- העבודה"): '' = לפי הכרטיס (לקוח חו״ל — אנגלית, אחרת עברית), 'he' / 'en' — נבחר. ההזמנה שומרת את השפה שלה (spec.docLang).
alter table customers add column if not exists doc_lang text not null default '';
