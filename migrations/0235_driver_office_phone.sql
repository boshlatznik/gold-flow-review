-- טלפון המשרד לנהגים (בעלים 17.11: "צריך עזרה? התקשר למשרד" במסך הכניסה של האפליקציה). נקבע בניהול → משאית → הגדרות החישוב
alter table truck_settings add column if not exists office_phone text not null default '';
