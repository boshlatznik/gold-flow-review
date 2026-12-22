-- קישור סוכן ↔ עובד (בעלים 25.10.2026: "האם הסוכן הוא חלק ממצבת העובדים? נראה שלא — בצע קישור"): לכל קישור לדף הסוכן —
-- המנהל במפעל שהוא הסוכן. הצעה שנפתחת מהדף נרשמת על שמו (לא על מי שיצר את הקישור), והכרטיס שלו בעובדים מראה "סוכן שטח".
-- קישור קיים ששמו הוא בדיוק שם של מנהל אחד במפעל — מקושר אליו, וההצעות שכבר נפתחו ממנו עוברות אליו. שני מנהלים באותו
-- שם, או אף אחד — לא נוגעים (הבעלים בוחר בניהול → מחירון → סוכנים).
alter table agent_links add column if not exists member_user_id text not null default '';

update agent_links l set member_user_id = m.user_id
from members m
where l.member_user_id = ''
  and m.plant_id = l.plant_id
  and m.role = 'manager'
  and trim(m.display_name) = trim(l.name)
  and (select count(*) from members x where x.plant_id = l.plant_id and x.role = 'manager' and trim(x.display_name) = trim(l.name)) = 1;

update quotes q set created_by = l.member_user_id
from agent_quotes a
join agent_links l on l.id = a.link_id
where a.quote_id = q.id and l.member_user_id <> '' and q.created_by = l.created_by;
