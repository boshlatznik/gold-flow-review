-- מחסן מבלטים: כתיבים שונים של אותו מבלט הופיעו כשני מבלטים ("57-646" / "57646", "0570" / "570", "DOT137159*",
-- "140127גש", "126504 מבלט קיים קטן"). המפתח (dotKey ב־src/lib/mes/rules/dies.ts) מתעלם עכשיו ממקף, כוכבית ונקודה,
-- מאפסים מובילים ומטקסט אחרי המספר. כאן: אותו מפתח ב־SQL, איחוד הכפולים (רשומה אחת, ההיסטוריה והמיקום נשמרים),
-- ועדכון המפתח ברשימות הפקעות. אחרי זה הפונקציה נמחקת.
create or replace function mes_dot_key(d text) returns text language sql immutable as $$
  select case when coalesce(h, '') !~ '[0-9]' then s
              else regexp_replace(regexp_replace(h, '[-*.]', '', 'g'), '^0+(?=[0-9])', '') end
  from (
    select s, substring(s from '^[A-Z0-9][A-Z0-9*./-]*') as h
    from (select regexp_replace(regexp_replace(upper(coalesce(d, '')), '[[:space:]"''׳״`]', '', 'g'), '^DOT[:.-]?(?=[0-9])', '') as s) a
  ) b
$$;

-- מי נשאר: עם היסטוריה (הכתיב של המערכת הישנה), לא נזרק, עם מיקום, הוותיק
create temporary table die_rekey on commit drop as
select id, plant_id, mes_dot_key(dot) as nk,
       first_value(id) over w as keep_id,
       row_number() over w as rn
from dies
window w as (
  partition by plant_id, mes_dot_key(dot)
  order by (legacy_history or legacy_jobs > 0) desc, legacy_jobs desc, (status <> 'scrapped') desc, (location <> '') desc, length(dot), created_at, id
);

-- איחוד הפרטים לרשומה שנשארת
update dies k set
  location = case when k.location <> '' then k.location else coalesce((select o.location from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id and r.rn > 1 and o.location <> '' limit 1), '') end,
  strip_location = case when k.strip_location <> '' then k.strip_location else coalesce((select o.strip_location from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id and r.rn > 1 and o.strip_location <> '' limit 1), '') end,
  strip = case when k.strip <> '' then k.strip else coalesce((select o.strip from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id and r.rn > 1 and o.strip <> '' limit 1), '') end,
  location_checked = (select max(o.location_checked) from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id),
  location_question = coalesce(k.location_question, (select o.location_question from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id and r.rn > 1 and o.location_question is not null limit 1)),
  arrived_on = (select min(o.arrived_on) from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id),
  legacy_jobs = (select max(o.legacy_jobs) from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id),
  legacy_sheets = (select max(o.legacy_sheets) from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id),
  legacy_last_used = (select max(o.legacy_last_used) from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id),
  legacy_first_used = (select min(o.legacy_first_used) from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id),
  legacy_history = (select bool_or(o.legacy_history) from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id),
  ordered_for = coalesce(k.ordered_for, (select o.ordered_for from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id and r.rn > 1 and o.ordered_for is not null limit 1)),
  note = coalesce((select string_agg(distinct o.note, ' · ') from dies o join die_rekey r on r.id = o.id where r.keep_id = k.id and o.note <> ''), ''),
  updated_at = now()
where k.id in (select keep_id from die_rekey where rn > 1);

-- ההיסטוריה עוברת לרשומה שנשארת, ונרשם האיחוד
update die_events e set die_id = r.keep_id from die_rekey r where e.die_id = r.id and r.rn > 1;
insert into die_events (id, plant_id, die_id, kind, note)
select gen_random_uuid()::text, r.plant_id, r.keep_id, 'merged', 'אוחד עם ' || o.dot || ' (אותו מבלט בכתיב אחר' || case when o.location <> '' then ', מיקום ' || o.location else '' end || ')'
from die_rekey r join dies o on o.id = r.id
where r.rn > 1;
delete from dies where id in (select id from die_rekey where rn > 1);
update dies d set dot_key = r.nk from die_rekey r where r.id = d.id and d.dot_key <> r.nk;

-- גיליונות שנחתכו במערכת החדשה ורשימת הפקעות מהמערכת הישנה — לפי המפתח החדש
update die_cuts set dot_key = mes_dot_key(dot_key) where dot_key <> mes_dot_key(dot_key);
create temporary table die_uses_rekey on commit drop as
select distinct on (plant_id, mes_dot_key(dot_key), poid)
       plant_id, mes_dot_key(dot_key) as dot_key, poid, customer, item_code, used_on, qty
from die_legacy_uses
where dot_key <> mes_dot_key(dot_key)
   or dot_key in (select mes_dot_key(x.dot_key) from die_legacy_uses x where x.dot_key <> mes_dot_key(x.dot_key))
order by plant_id, mes_dot_key(dot_key), poid, (dot_key = mes_dot_key(dot_key)) desc;
delete from die_legacy_uses u using die_uses_rekey r
where u.plant_id = r.plant_id and mes_dot_key(u.dot_key) = r.dot_key and u.poid = r.poid;
insert into die_legacy_uses (plant_id, dot_key, poid, customer, item_code, used_on, qty)
select plant_id, dot_key, poid, customer, item_code, used_on, qty from die_uses_rekey;

-- מספר הפקעות מהמערכת הישנה: מהרשימה (כמו בסנכרון)
update dies d set legacy_jobs = greatest(d.legacy_jobs, n.jobs)
from (select plant_id, dot_key, count(*)::int as jobs from die_legacy_uses group by plant_id, dot_key) n
where n.plant_id = d.plant_id and n.dot_key = d.dot_key and n.jobs > d.legacy_jobs;

drop function mes_dot_key(text);
