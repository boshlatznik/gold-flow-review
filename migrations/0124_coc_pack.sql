-- C.O.C מפושט (בעלים 26.10.2026): האריזה והמשקל הכולל של משלוח — kind 'pack', key = "<delivery_id>|<job_no>"
alter table coc_facts drop constraint if exists coc_facts_kind_check;
alter table coc_facts add constraint coc_facts_kind_check check (kind in ('spec', 'fsc', 'item', 'pack'));
