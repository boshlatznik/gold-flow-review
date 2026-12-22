-- משקל קרטון שנשמר — עם מה שהיה כשנשקל: יח׳ בקרטון ומשקל הנייר (תחנת הנייר). השתנו — המשקל משתנה באותו יחס (משתמש, 19.10.2026)
alter table pack_weights add column if not exists per_carton integer not null default 0;
alter table pack_weights add column if not exists gsm numeric not null default 0;
