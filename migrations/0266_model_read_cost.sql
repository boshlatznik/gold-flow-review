-- עלות לכל קריאת מודל (בעלים 22.11.2026: "מחירי מודלים מ־Vercel AI Gateway"). מחירים לא נכתבים בקוד: הם נקראים מהקטלוג של ה־Gateway
-- בזמן הקריאה, והעלות שחושבה נשמרת על הקריאה עצמה (שינוי מחיר אחר כך לא משנה היסטוריה). NULL = לא ידוע (המודל לא החזיר שימוש בטוקנים,
-- או שאין לו מחיר בקטלוג) — לעולם לא אפס. מוסיף בלבד. src/lib/mes/ai/model-prices.server.ts, docs/intake-learning-loop.md.
alter table order_model_reads add column if not exists prompt_tokens integer;
alter table order_model_reads add column if not exists completion_tokens integer;
alter table order_model_reads add column if not exists cached_tokens integer;
alter table order_model_reads add column if not exists cost_usd numeric(14, 8);
