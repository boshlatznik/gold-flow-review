-- עובד שהוא גם סוכן מכירות (בעלים 1.11: "הסוכן עובד א הוא גם עובד - הוא לא נראה ברשימה - צריך להוסיף במסך העובדים סימון
-- שהוא סוכן - יראה ברשימת הסוכנים"). סוכן = מנהל עם תפקיד מכירות, או חבר שסומן כאן (api/sales-agents.ts).
alter table members add column if not exists sales_agent boolean not null default false;
-- מספר הסוכן בחשבשבת (AgentWarehouseNames, Sort=1) — כשהשם שונה ("עובד א" / "מחאמיד אבראהים"; "שים לב שהוא סוכן גם בחשבשבת")
alter table members add column if not exists hash_agent_no integer;
