-- עריכת טיוטת תעודה לפני ההנפקה (בעלים 5.11.2026: "חסרים מספר דברים להפקת תעודת ייצוא").
-- pallet_no = על איזה משטח השורה, כמו שהמחסן קורא לו ("1", "1-3"): שתי שורות על "משטח מספר 1" הן משטח אחד. '' = לא נרשם, ומודפס מספר המשטחים כמו קודם.
-- carton_kg = משקל קרטון של השורה, כדי שהטיוטה תציג מה שהוקלד. 0 = לא נרשם.
-- per_carton_set = יח׳ בקרטון הוקלדו ביד בטיוטה: סריקה נוספת לא דורסת אותן.
alter table delivery_lines add column if not exists pallet_no text not null default '';
alter table delivery_lines add column if not exists carton_kg numeric not null default 0;
alter table delivery_lines add column if not exists per_carton_set boolean not null default false;
