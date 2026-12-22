-- מפעלי ניסיון: התחנות שהקונה סימן (מה שיש לו ברצפה — rules/trial.ts readStations; ריק = מפעל קרטון),
-- והפס אחרי ההצלחה הראשונה (תחום, עובדים, מה רץ היום, תפקיד) — profile JSON; profile_closed: סגר את הפס, לא שואלים שוב
alter table trial_plants add column if not exists stations text not null default '';
alter table trial_plants add column if not exists profile text not null default '';
alter table trial_plants add column if not exists profile_closed boolean not null default false;
-- ליד חם: מתי נשלח המייל לבעלים של אות הזהב (פעם אחת לליד)
alter table trial_plants add column if not exists hot_mailed_at timestamptz;
