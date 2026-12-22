-- אפליקציית הנהג 2.0 (בעלים 16.11): טעינה מהטלפון כטיוטה לאישור המשרד, וספירת המשטחים על המשאית.
-- טיוטה שנבנתה בטלפון של משאית: התעודה שהמשרד מנפיק ממנה משויכת למשאית הזו, ליום ההנפקה.
alter table ship_scans add column if not exists device_id text references driver_devices(id) on delete set null;
-- "הנהג צריך לאשר שספר את מספר המשטחים": כמה משטחים בתעודות של הסידור כשספר, כמה ספר, ומתי.
-- סידור שהשתנה אחרי הספירה (נוספה תעודה) דורש ספירה חדשה.
alter table truck_day_plans add column if not exists load_expected integer;
alter table truck_day_plans add column if not exists load_counted integer;
alter table truck_day_plans add column if not exists load_counted_at timestamptz;
-- קוד אימות לבקשת חיבור (Grok, סקירה 16.11): 4 ספרות שמופיעות בטלפון וליד הבקשה במשרד. המאשר משווה, ולא מאשר טלפון של מישהו אחר.
alter table driver_pair_requests add column if not exists match_code text not null default '';
