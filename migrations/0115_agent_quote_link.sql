-- קישור ללקוח ל־PDF של הצעה מדף הסוכן (בעלים, 24.10: "וואטסאפ לא נפתח" — דפדפן שלא משתף קובץ PDF, כמו Samsung Internet).
-- הקבצים במערכת פרטיים (רק למחובר מהמפעל); להצעה שיוצאת ללקוח — קוד אקראי ארוך (נשמר רק הגיבוב שלו), שפותח את ה־PDF
-- הזה בלבד, ל־90 יום. share_pdf — הקובץ ששמור ב־Blob.
alter table agent_quotes add column if not exists share_hash text not null default '';
alter table agent_quotes add column if not exists share_pdf text not null default '';
alter table agent_quotes add column if not exists share_until timestamptz;
create index if not exists agent_quotes_share on agent_quotes (share_hash) where share_hash <> '';
