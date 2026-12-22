-- "מיקום" ו"מיקום המבלט" בהוראות השטאנץ אוחדו לשדה אחד ("מיקום המבלט"): ערך שנרשם רק ב"מיקום" עובר אליו.
-- הערך הישן נשאר בנתונים (לא נמחק). כמו סנכרון — לא מנתק פקעות מהמערכת הישנה. JSON פגום — מדלגים עליו.
create or replace function mes_try_jsonb(t text) returns jsonb language plpgsql immutable as $$
begin
  return t::jsonb;
exception when others then
  return null;
end $$;

set local nativ.legacy_sync = 'on';
update orders
set center_traits = jsonb_set(mes_try_jsonb(center_traits), '{die,diePlace}', to_jsonb(mes_try_jsonb(center_traits) -> 'die' ->> 'location'))::text
where mes_try_jsonb(center_traits) is not null
  and jsonb_typeof(mes_try_jsonb(center_traits) -> 'die') = 'object'
  and coalesce(mes_try_jsonb(center_traits) -> 'die' ->> 'location', '') <> ''
  and coalesce(mes_try_jsonb(center_traits) -> 'die' ->> 'diePlace', '') = '';
