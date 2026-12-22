set local lock_timeout = '5s';
-- Dies PR A3 (23.11.2026): חיפוש עבודות והזמנות לפי מספר מבלט. תוספתי בלבד: פונקציות + אינדקס, בלי update ובלי drop של נתונים.
-- mes_die_key: אותה פונקציה כמו mes_dot_key של מיגרציה 0065, והיא התאום ב־SQL של dotKey ב־src/lib/mes/rules/dies.ts. בשם אחר בכוונה: 0065 מוחקת את mes_dot_key בסופה
--   (ובדיקה ב־dies.test.ts מריצה אותה שוב), ופונקציה שהאינדקס קורא לה לא יכולה להיעלם יחד איתה.ts.
-- mes_job_dot_keys: התאום ב־SQL של jobDotKeys (api/dies.ts) — כל מפתחות המבלט של הזמנה: מאפיין השטאנץ / כלי המפרט, DOT בתיאור או בפרטים,
--   "מבלט: …" / DGLW6583 / MY171593 בתיאור או בפרטים בנפרד, ומק"ט שהוא DOT. מבחן משווה את שתיהן על אותן שורות.
-- mes_job_search_keys: המפתחות, ובנוסף "ספרות המבלט" (dieDigits: 171593 גם ל־MY171593, X2542 גם ל־DGLX2542) — מה שהחיפוש משווה אליו, ועליו האינדקס.
create or replace function public.mes_die_key(d text) returns text language sql immutable set search_path = pg_catalog, public as $$
  select case when coalesce(h, '') !~ '[0-9]' then s
              else regexp_replace(regexp_replace(h, '[-*.]', '', 'g'), '^0+(?=[0-9])', '') end
  from (
    select s, substring(s from '^[A-Z0-9][A-Z0-9*./-]*') as h
    from (select regexp_replace(regexp_replace(upper(coalesce(d, '')), '[[:space:]"''׳״`]', '', 'g'), '^DOT[:.-]?(?=[0-9])', '') as s) a
  ) b
$$;

-- JSON שבור לא מפיל כתיבה לטבלה (הפונקציה באינדקס): ריק
create or replace function public.mes_die_json(j text, kind text) returns text language plpgsql immutable set search_path = pg_catalog, public as $$
declare doc jsonb;
begin
  if j is null or left(btrim(j), 1) <> '{' then return ''; end if;
  doc := j::jsonb;
  if kind = 'dot' then
    -- center_traits: רק מחרוזת (parseCenterTraits זורק כל דבר אחר)
    return case when jsonb_typeof(doc #> '{die,dot}') = 'string' then btrim(doc #>> '{die,dot}') else '' end;
  end if;
  -- spec.dieTool: מחרוזת או מספר (parseSpec), עד 800 תווים
  return case when jsonb_typeof(doc -> 'dieTool') in ('string', 'number') then btrim(left(doc ->> 'dieTool', 800)) else '' end;
exception when others then
  return '';
end
$$;

-- dieInText: ליד "מבלט" / dot; תבניות מוכרות; ואחרי "מבלט" — הקוד שבסוף אחרי מקף
create or replace function public.mes_die_in_text(t text) returns text language sql immutable set search_path = pg_catalog, public as $$
  select coalesce(
    (regexp_match(coalesce(t, ''), '(?:מבלט|dot)\s*[:#-]?\s*([A-Za-z]{0,6}[0-9]{3,}[A-Za-z0-9]*)', 'i'))[1],
    upper((regexp_match(coalesce(t, ''), '(?<![A-Za-z0-9])(DGL[A-Z][0-9]{3,}[A-Za-z0-9]*|MY[0-9]{5,}[A-Za-z0-9]*)(?![A-Za-z0-9])', 'i'))[1]),
    case when coalesce(t, '') like '%מבלט%'
         then (regexp_match(regexp_replace(coalesce(t, ''), '^\s+|\s+$', '', 'g'), '[-–]\s*([A-Za-z]{0,6}[0-9]{4,}[A-Za-z0-9]*)\s*$'))[1]
    end,
    ''
  )
$$;

create or replace function public.mes_job_dot_keys(center_traits text, spec text, description text, details text, item_code text) returns text[] language sql immutable set search_path = pg_catalog, public as $$
  select coalesce(array_agg(distinct k), '{}'::text[]) from (
    select public.mes_die_key(coalesce(nullif(public.mes_die_json(center_traits, 'dot'), ''), public.mes_die_json(spec, 'tool'))) as k
    union
    select public.mes_die_key(m[1]) from regexp_matches(coalesce(description, '') || ' ' || coalesce(details, ''), '(?<![A-Za-z0-9_])dot\s*[-:]?\s*([0-9]{4,}[a-z]?)', 'gi') as m
    union
    select public.mes_die_key(public.mes_die_in_text(description))
    union
    select public.mes_die_key(public.mes_die_in_text(details))
    union
    select public.mes_die_key(case when btrim(coalesce(item_code, '')) ~* '^dot\s*[-:]?\s*[0-9]{4,}' then btrim(item_code) end)
  ) q where k <> ''
$$;

create or replace function public.mes_die_digits(k text) returns text language sql immutable set search_path = pg_catalog, public as $$
  select coalesce((regexp_match(k, '^[A-Z]{0,4}([0-9]{5,})$'))[1], (regexp_match(k, '^[A-Z]{0,4}([A-Z][0-9]{4})$'))[1], '')
$$;

create or replace function public.mes_job_search_keys(center_traits text, spec text, description text, details text, item_code text) returns text[] language sql immutable set search_path = pg_catalog, public as $$
  select coalesce(array_agg(distinct x), '{}'::text[])
  from unnest(public.mes_job_dot_keys(center_traits, spec, description, details, item_code)) k,
       lateral (values (k), (public.mes_die_digits(k))) v(x)
  where x <> ''
$$;

create index if not exists orders_die_search_idx on orders using gin (public.mes_job_search_keys(center_traits, spec, description, details, item_code));
