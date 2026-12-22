-- רכבים נפרדים מטלפונים (בעלים 18.11, 00:04: "a truck in manage is really a connected phone ... vehicles entity separate from phones").
-- כל שורה ב־driver_devices היא רכב (kind = vehicle) או טלפון (kind = phone). הסידורים, השיבוצים והמיקומים שייכים לרכב;
-- הטלפון שנוהג ברכב: הטלפון הקבוע של הרכב (default_phone_id), או טלפון אחר ליום מסוים (truck_day_plans.phone_id).
-- שורה ישנה שהיא גם טלפון וגם רכב (לפני השינוי) ממשיכה לעבוד: טלפון בלי רכב משויך נוהג ב"עצמו".
alter table driver_devices add column if not exists kind text not null default 'vehicle';
alter table driver_devices add column if not exists plate text not null default '';
alter table driver_devices add column if not exists active boolean not null default true;
alter table driver_devices add column if not exists default_phone_id text;
alter table truck_day_plans add column if not exists phone_id text;

-- ההגדרה של הבעלים (18.11): ISUZU = משאית 1 (15 + נגרר 6, נהג שמואל); הכרטיס "שמואל" = הטלפון של שמואל, והסידור של מחר עובר לרכב;
-- "the owner" = הטלפון של הבעלים; "מוטי" = בדיקה ישנה, מוסתרת (ההיסטוריה נשארת); דוקאטו חדשה: 6 משטחים, בלי נגרר.
do $$
declare
  p text;
  v text;
  s text;
begin
  for p in select distinct plant_id from driver_devices where name = 'ISUZU' and revoked_at is null loop
    select id into v from driver_devices where plant_id = p and name = 'ISUZU' and revoked_at is null order by created_at limit 1;
    select id into s from driver_devices where plant_id = p and name = 'שמואל' and revoked_at is null order by created_at limit 1;
    update driver_devices set name = 'משאית 1 – ISUZU', kind = 'vehicle', capacity_pallets = 15, trailer_pallets = 6, default_phone_id = s where id = v;
    if s is not null then
      update driver_devices set kind = 'phone' where id = s;
      -- סידור של שמואל מהיום והלאה עובר לרכב. שורה ריקה של הרכב באותו יום (בלי תחנות) מפנה מקום
      delete from truck_day_plans t where t.device_id = v and t.day >= current_date - 1 and jsonb_array_length(t.stops) = 0
        and exists (select 1 from truck_day_plans x where x.device_id = s and x.day = t.day);
      update truck_day_plans t set device_id = v, driver_name = case when t.driver_name = '' then 'שמואל' else t.driver_name end
        where t.device_id = s and t.day >= current_date - 1 and not exists (select 1 from truck_day_plans x where x.device_id = v and x.day = t.day);
      update truck_assignments set device_id = v where device_id = s and day >= current_date - 1;
      update truck_planned_jobs set device_id = v where device_id = s and day >= current_date - 1;
      update route_requests set device_id = v where device_id = s and day >= current_date - 1;
    end if;
    update driver_devices set kind = 'phone' where plant_id = p and name = 'the owner' and revoked_at is null;
    update driver_devices set active = false where plant_id = p and name = 'מוטי';
    if not exists (select 1 from driver_devices where plant_id = p and name = 'דוקאטו') then
      insert into driver_devices (id, plant_id, name, created_by, created_by_name, kind, capacity_pallets, trailer_pallets)
      values (gen_random_uuid()::text, p, 'דוקאטו', 'migration', 'הגדרת צי 18.11', 'vehicle', 6, 0);
    end if;
  end loop;
end $$;
