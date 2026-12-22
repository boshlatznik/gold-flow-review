-- בעלים 8.11, 192289: "צריך לרשום בכרטיס ע"י מי". הזמנה בלי מספר פנימי (מהמערכת הישנה) לא נרשמת ביומן השינויים, אז השם נשמר על השורה.
alter table orders add column if not exists cancelled_by_name text not null default '';
