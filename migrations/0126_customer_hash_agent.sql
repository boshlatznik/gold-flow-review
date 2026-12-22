-- סוכן חשבשבת בכרטיס הלקוח (בעלים 30.10.2026: "תוסיף את הסוכנים הרלוונטיים ללקוחות הרלוונטיים" — "לרשום על הלקוח את סוכן
-- חשבשבת"): המספר והשם של הסוכן בחשבשבת, גם כשאין לו משתמש ב־GOLD FLOW. כשיש לו — agent_user_id הוא הסוכן במערכת.
alter table customers add column if not exists hash_agent_no integer;
alter table customers add column if not exists hash_agent_name text not null default '';
