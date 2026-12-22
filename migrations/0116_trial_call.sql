-- מפעלי ניסיון: "Request a call" (בעלים 24.10) — מתי הקונה ביקש שיחה; הליד מסומן Call בלוח (חם מצילום בלבד)
alter table trial_plants add column if not exists call_requested_at timestamptz;
