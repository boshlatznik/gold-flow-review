-- כל פנייה של סוכן הדפסה שואלת מתי הוא עצמו הדפיס לאחרונה (rules/agent-wait.ts: 2 שניות רק כשמדפיסים דרכו בפועל,
-- משתמש 18.10.2026). אינדקס — שהשאלה הזו לא תסרוק את כל ההיסטוריה של המפעל בכל 2–5 שניות.
create index if not exists print_jobs_agent_claimed_idx on print_jobs (agent_id, claimed_at desc);

-- סוכן גיבוי (משתמש, 18.10.2026: "שישאר כגיבוי ה־NUC — כל ההדפסות כולל המדבקות יצאו מ־GOLD"):
-- לוקח עבודה רק כשאין סוכן ראשי מחובר (לא פנה ב־3 הדקות האחרונות), ועד אז שואל פעם בדקה.
alter table print_agents add column if not exists backup boolean not null default false;
