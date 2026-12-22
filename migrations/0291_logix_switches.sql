-- LOGIX שלב 3: המתגים. הכל nullable, וכשאין ערך = כבוי (בלי default כבד ובלי שכתוב טבלה).
-- truck_settings.logix_partial: off | trial | on — מסירה חלקית וקליטת תעודה שנחתמה ביד. trial = רק משאית שבניסיון.
-- truck_settings.logix_paper_hours: אחרי כמה שעות תעודה לא חתומה היא חריג (null = 72; החלטת בעלים 8, 22.11).
-- truck_settings.logix_hash_gate: תעודה עוברת לחשבשבת רק אחרי חתימה או אישור מנהל (החלטת בעלים 3). null/false = כמו היום.
-- driver_devices.logix_trial_until: המשאית בניסיון עד התאריך הזה (כולל). "קודם במשאית אחת לשבוע".
alter table truck_settings add column if not exists logix_partial text;
alter table truck_settings add column if not exists logix_paper_hours integer;
alter table truck_settings add column if not exists logix_hash_gate boolean;
alter table driver_devices add column if not exists logix_trial_until date;
