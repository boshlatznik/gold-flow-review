-- סביבת ניהול לפי תפקיד: למנהל תפקיד אחד או כמה (owner, sales, print, production, admin — rules/roles.ts), ברשימה מופרדת בפסיקים.
-- מנהל שלא נקבע לו תפקיד — בלי תפקיד (רואה את מסך הבית ומסכי הרצפה בלבד), עד שהבעלים קובע.
-- הבעלים: מי שפתח את המפעל — המנהל הראשון של המפעל (לפי מועד ההצטרפות), כדי שיהיה מי שקובע תפקידים. עובד (operator) — בלי תפקיד, כמו היום.
alter table members add column if not exists roles text not null default '';
update members m set roles = 'owner'
where m.role = 'manager' and m.roles = ''
  and not exists (select 1 from members o where o.plant_id = m.plant_id and (',' || o.roles || ',') like '%,owner,%')
  and m.user_id = (
    select f.user_id from members f where f.plant_id = m.plant_id and f.role = 'manager' order by f.created_at, f.user_id limit 1
  );

-- סוכן המכירות של הלקוח: נרשם בפתיחת הלקוח ובניהולו. מנהל מכירות רואה רק לקוחות שהוא הסוכן שלהם
alter table customers add column if not exists agent_user_id text;
create index if not exists customers_agent_idx on customers (plant_id, agent_user_id);

-- מי פתח את הצעת המחיר (הצעה ללקוח חדש שעוד אין לו סוכן — נשארת אצל מי שפתח)
alter table quotes add column if not exists created_by text not null default '';
