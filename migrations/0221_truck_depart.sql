-- שעת יציאה של משאית ליום (בעלים 17.11: "שעת היציאה צריכה להיות שונה אם הזמן מתקדם. זה צריך להיות דינמי וחלק מן הסידור").
-- ריק = שעת היציאה מההגדרות. להיום: אף פעם לא לפני עכשיו (route-plan departureMinute).
alter table truck_day_plans add column if not exists depart_minute integer;
