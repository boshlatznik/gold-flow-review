-- הפרדה מוחלטת בין מפעלים באותו מסד (הבעלים 9.12.2026: "תיהיה הפרדה מוחלטת במסד הנתונים"). שכבה שנייה, במסד עצמו, מתחת לבדיקת
-- ה־plant_id שבקוד (scripts/plant-scope-audit.mjs). מה שהמיגרציה עושה, ולמה זה לא משנה כלום היום:
--
--   • תפקיד gold_app (NOLOGIN). האתר עובר אליו רק כשהמתג DB_RLS=on בהגדרות Vercel (src/lib/db-scope.ts), ורק בבקשה של משתמש
--     שמפעל שלו ידוע (requireMember): כל שאילתה רצה בטרנזקציה עם `set local role gold_app` ו־`set_config('app.plant_id', <המפעל>, true)`.
--   • RLS על כל טבלה שיש בה עמודת plant_id, עם שתי מדיניויות:
--       gf_plant_app    — ל־gold_app בלבד: רואה וכותב רק שורות של המפעל שבבקשה (ועמודה שמותר בה null — גם שורות בלי מפעל, למשל בקשת
--                         חיבור טלפון שעוד לא אושרה). מפעל ב' לא קורא ולא כותב שורה של מפעל א', גם אם שאילתה בקוד שכחה את התנאי.
--       gf_other_roles  — לכל תפקיד אחר (למשל תפקיד הקריאה בלבד של db-read.yml): כמו היום, בלי סינון.
--     הבעלים של הטבלאות (התפקיד שהאתר והמיגרציות מתחברים בו היום) לא כפוף ל־RLS בכלל (אין FORCE) — כל עוד המתג כבוי, שום שאילתה
--     לא משתנה, גם לא בזמן.
--   • gf_protect_plant_tables(): מגינה על כל טבלה עם plant_id שעוד לא מוגנת, ונותנת ל־gold_app הרשאות. מיגרציה שמוסיפה טבלה עם plant_id
--     קוראת לה בסוף (select gf_protect_plant_tables();) — הבדיקה _test/db/plant-rls.test.ts נכשלת על טבלה כזו שלא מוגנת.
--   • אין לתפקיד הרשאה ליצור תפקידים (CREATEROLE)? המיגרציה לא נכשלת: היא כותבת הודעה ומדלגת, והמתג נשאר בלי השפעה
--     (rlsReady בודק שהתפקיד קיים ושהחיבור חבר בו לפני שהוא משתמש בו).
-- תוספת בלבד: אין שינוי עמודה, אין מחיקה. ביטול: `alter table … disable row level security` (לא נדרש כל עוד המתג כבוי).
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'gold_app') then
    begin
      create role gold_app nologin;
    exception when insufficient_privilege then
      raise notice 'gold_app: this role may not create roles — RLS stays inactive';
    end;
  end if;
end $$;

create or replace function gf_plant_scope() returns text language sql stable as $$
  select nullif(current_setting('app.plant_id', true), '')
$$;

create or replace function gf_protect_plant_tables() returns integer language plpgsql as $$
declare
  r record;
  n integer := 0;
begin
  if not exists (select 1 from pg_roles where rolname = 'gold_app') then
    return 0;
  end if;
  execute 'grant usage on schema public to gold_app';
  for r in
    select c.table_name, c.is_nullable
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'plant_id' and t.table_type = 'BASE TABLE'
    order by c.table_name
  loop
    begin
    -- only where it is not on yet: a second run (0361, a later migration) takes no ACCESS EXCLUSIVE lock on every plant table (release-1210)
    if not exists (select 1 from pg_class k join pg_namespace ns on ns.oid = k.relnamespace where ns.nspname = 'public' and k.relname = r.table_name and k.relrowsecurity) then
      execute format('alter table %I enable row level security', r.table_name);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = r.table_name and policyname = 'gf_plant_app') then
      if r.is_nullable = 'YES' then
        execute format(
          'create policy gf_plant_app on %I to gold_app using (plant_id is null or plant_id::text = gf_plant_scope()) with check (plant_id is null or plant_id::text = gf_plant_scope())',
          r.table_name);
      else
        execute format(
          'create policy gf_plant_app on %I to gold_app using (plant_id::text = gf_plant_scope()) with check (plant_id::text = gf_plant_scope())',
          r.table_name);
      end if;
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = r.table_name and policyname = 'gf_other_roles') then
      execute format('create policy gf_other_roles on %I using (current_user <> ''gold_app'') with check (current_user <> ''gold_app'')', r.table_name);
    end if;
    n := n + 1;
    exception when insufficient_privilege then
      raise notice 'gf_protect_plant_tables: % is not owned by %, skipped', r.table_name, current_user;
    end;
  end loop;
  -- גם הטבלאות בלי plant_id (משתמשים, טבלאות־בן): gold_app צריך להמשיך לעבוד בהן כמו היום
  execute 'grant select, insert, update, delete on all tables in schema public to gold_app';
  execute 'grant usage, select, update on all sequences in schema public to gold_app';
  -- tables and sequences a later migration adds (a child table with no plant_id) are usable by gold_app too (release-1210)
  execute 'alter default privileges in schema public grant select, insert, update, delete on tables to gold_app';
  execute 'alter default privileges in schema public grant usage, select, update on sequences to gold_app';
  return n;
end $$;

select gf_protect_plant_tables();

-- החיבור של האתר חייב להיות חבר ב־gold_app כדי ש־`set local role gold_app` יעבוד. כאן — התפקיד שמריץ את המיגרציות (אצלנו גם האתר);
-- תפקיד אחר — הבעלים מוסיף `grant gold_app to <role>` (rlsReady בודק, והמתג לא נדלק בלעדיו)
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'gold_app') and not pg_has_role(current_user, 'gold_app', 'member') then
    execute format('grant gold_app to %I', current_user);
  end if;
exception when others then
  raise notice 'grant gold_app: %', sqlerrm;
end $$;
