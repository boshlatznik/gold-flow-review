-- איך הסוכן בונה את הפקס (בעלים 15.11.2026, אחרי שתי בדיקות):
--   pcl    — הסוכן ממיר את העמוד ל־PCL 5 (raster שחור־לבן) ומוסיף @PJL LFAX. ברירת המחדל.
--   driver — דרך הדרייבר של המדפסת לקובץ. נבדק: הדרייבר כותב PCL XL, והמדפסת הדפיסה במקום לשלוח פקס.
alter table meal_settings add column if not exists fax_mode text not null default 'pcl';
