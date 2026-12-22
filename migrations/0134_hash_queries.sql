-- דוחות חשבשבת — שאילתא ישירה (בעלים 1.11.2026). הממסר בין המסך לסוכן ב־MAIN_SERVER נשמר בזיכרון הזמני של Vercel
-- (Runtime Cache) כדי לא להעיר את Neon; הטבלה הזו היא רק הגיבוי לסביבה בלי Runtime Cache (hash-query.server.ts).
create table if not exists hash_queries (
  key text primary key,
  value text not null,
  expires_at timestamptz not null
);
create index if not exists hash_queries_expires on hash_queries (expires_at);
