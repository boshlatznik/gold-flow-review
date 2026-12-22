-- ייבוא מחדש מהמערכת הישנה (בעלים 31.10.2026, הלילה לפני המעבר): האתר מבקש מהסוכן ב־GOLD-SERVER לאפס את המצב שלו —
-- נקודת חיתוך חדשה וריצה מלאה. הסוכן רץ כמשתמש שלו ולכן יכול לכתוב את הקובץ שלו (reimport-2022.cmd כמשתמש רגיל נחסם:
-- Access denied; כמנהל עבר). "מחיקה וייבוא מחדש" ממלא את הבקשה.
alter table legacy_sync add column if not exists reset_id text not null default '';
alter table legacy_sync add column if not exists reset_cutoff text not null default '';
