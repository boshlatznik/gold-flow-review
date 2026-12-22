-- גרסת אפליקציית הנהג בכל טלפון (בעלים 22.11): הטלפון שולח אותה ב־hello, וכרטיס המשאית מציג אותה.
-- כך יודעים מתי כל המשאיות עברו ל־1.0.17 (כתובת העדכון החדשה) ואפשר למחוק את פרויקט ההורדה הישן.
-- מוסיף בלבד, ריק לטלפון ישן.
alter table driver_devices add column if not exists app_version text;
alter table driver_devices add column if not exists app_version_at timestamptz;
