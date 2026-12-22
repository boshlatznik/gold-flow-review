-- שחזור גיבוי לענף נפרד (.github/workflows/restore.yml): הענף נוצר כהעתק של המסד, ולכן קודם מוחקים בו את מה שהאתר
-- יצר בסכמת public — טבלאות, תצוגות, רצפים, פונקציות וטיפוסים — ובונים מחדש מהגיבוי. הרחבות והסכמה עצמה נשארים.
-- רץ רק על הענף החדש (התהליך בודק שהכתובת שלו שונה מהמסד החי), ובאותה טרנזקציה עם הבנייה.
--
-- כל פקודת drop נבנית עם format ו־%I מהשם השמור בקטלוג (nspname / relname / proname / typname), וכל הפקודות של שלב נבנות בשאילתה
-- אחת לפני המחיקה הראשונה שלו. עד 25.11 השם בא מ־oid::regclass::text תוך כדי המחיקה: טבלה שנמחקה ב־cascade לקחה איתה תצוגה,
-- ולתצוגה שכבר לא קיימת regclass מחזיר את ה־oid כמספר — "drop view if exists 33154" (שגיאת תחביר, ריצת השחזור 45573529057).
-- if exists מדלג על מה ש־cascade כבר מחק.
do $$
declare
  stmt text;
  stmts text[];
begin
  -- טבלאות, תצוגות, טבלאות זרות וטיפוסים מורכבים; תצוגות קודם (שום טבלה לא תלויה בהן)
  select coalesce(array_agg(format('drop %s if exists %I.%I cascade',
           case c.relkind when 'v' then 'view' when 'm' then 'materialized view' when 'f' then 'foreign table' when 'c' then 'type' else 'table' end,
           n.nspname, c.relname)
         order by case c.relkind when 'v' then 0 when 'm' then 1 else 2 end, c.relname), '{}')
    into stmts
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind in ('r', 'p', 'v', 'm', 'f', 'c')
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e');
  foreach stmt in array stmts loop
    execute stmt;
  end loop;

  select coalesce(array_agg(format('drop sequence if exists %I.%I cascade', n.nspname, c.relname) order by c.relname), '{}')
    into stmts
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'S'
    and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e');
  foreach stmt in array stmts loop
    execute stmt;
  end loop;

  select coalesce(array_agg(format('drop %s if exists %I.%I(%s) cascade',
           case p.prokind when 'p' then 'procedure' when 'a' then 'aggregate' else 'function' end,
           n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
         order by p.proname), '{}')
    into stmts
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e');
  foreach stmt in array stmts loop
    execute stmt;
  end loop;

  select coalesce(array_agg(format('drop type if exists %I.%I cascade', n.nspname, t.typname) order by t.typname), '{}')
    into stmts
  from pg_type t join pg_namespace n on n.oid = t.typnamespace
  where n.nspname = 'public' and t.typtype in ('e', 'd', 'r') and t.typrelid = 0
    and not exists (select 1 from pg_depend d where d.objid = t.oid and d.deptype = 'e');
  foreach stmt in array stmts loop
    execute stmt;
  end loop;
end $$;
