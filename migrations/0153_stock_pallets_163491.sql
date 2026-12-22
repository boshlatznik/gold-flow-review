-- פקע 163491 מהמערכת הישנה (בעלים 3.11: "תוציא לי שילוט", "כל משטח 5000", "נשארו 2 משטחים"): במחסן שני משטחים בלי שלט.
-- נרשמים שני משטחים, 163491/1 ו־163491/2, כאילו יצאו מהתחנה האחרונה, כדי שיהיה שלט, ברקוד וסריקה לתעודה. במחסן נשארים 10,000.
-- pallets.from_stock: כמה מהמשטח כבר נספר במחסן דרך ההעברות מהישנה. הוא יורד מהפקע הישנה, ולכן לא נספר פעמיים (rules/hash-balance.ts).
-- לפני: במחסן 9,425 (הגיעו 91,750, יצאו 82,325). הפער של 575 הוא מלאי מייצור קודם: המשטח השני לוקח 4,425 מהרשום.
-- התאמה מדויקת בלבד: אם הפקע כבר לא כמו בבדיקה (תעודה נוספת, משטח, העברה), לא נעשה כלום, והקובץ לא ירוץ שוב. אחרי הפריסה בודקים במסך המשלוחים: 10,000 ו־2 משטחים.
-- התאריך על השלט: ההעברה האחרונה מהדבקה למחסן. משטח אפשר לבטל בתנועות הפקע, עד שנקלטת תעודה חתומה של ההזמנה.
alter table pallets add column if not exists from_stock integer not null default 0;

do $$
declare
  p record;
  moved integer;
  last_in timestamptz;
  taken integer;
  snap text;
  i integer;
  no text;
begin
  select w.id, w.plant_id, w.order_id, w.status, w.qty, w.gross_qty, w.job_type, w.created_by, w.sheet_ups, w.comb_code, w.sheet_cut, w.cut_step_id, w.after_route,
         o.customer, o.order_no, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description
    into p
    from work_orders w join orders o on o.id = w.order_id
   where w.wo_no = '163491' and w.legacy_no = '163491' and o.item_code = 'BOX1680' and w.status = 'released';
  if not found then
    raise notice '163491: no such job here, nothing done';
    return;
  end if;

  select coalesce(sum(replace(substring(m.summary from ' · ([0-9,]+) יח׳$'), ',', '')::integer), 0), max(m.created_at) into moved, last_in
    from movements m
   where m.work_order_id = p.id and m.kind = 'legacy' and m.undone_at is null
     and m.summary like 'העברה: % → ממתין למשלוח · %' and m.summary not like 'העברה: ממתין למשלוח → %';
  select coalesce(sum(m.qty), 0) into taken from delivery_stock_moves m where m.plant_id = p.plant_id and m.order_id = p.order_id;
  if moved <> 91750 or taken <> 82325
     or exists (select 1 from pallets x where x.source_wo_id = p.id)
     or exists (select 1 from work_orders x where x.plant_id = p.plant_id and x.wo_no like '163491/%')
     or not exists (select 1 from route_steps s where s.work_order_id = p.id and s.center_id = 'ship' and s.status = 'active')
     or not exists (select 1 from route_steps s where s.work_order_id = p.id and s.center_id = 'glue' and s.status = 'done') then
    raise notice '163491: not as checked (moved %, taken %), nothing done', moved, taken;
    return;
  end if;

  -- כמו שמשטח שומר את מצב הפקע, כדי שאפשר יהיה לבטל: הכמות בפקע לא משתנה
  select json_build_object(
           'status', p.status, 'qty', p.qty, 'grossQty', p.gross_qty, 'merged', '[]'::json, 'comboParts', '[]'::json,
           'steps', (select coalesce(json_agg(json_build_object('id', s.id, 'seq', s.seq, 'centerId', s.center_id, 'status', s.status, 'queuePos', s.queue_pos, 'rework', s.rework, 'split', s.split, 'cutMult', s.cut_mult) order by s.seq), '[]'::json)
                       from route_steps s where s.work_order_id = p.id),
           'runs', (select coalesce(json_agg(json_build_object('id', r.id, 'stepId', r.step_id, 'machineId', r.machine_id, 'operatorId', r.operator_id, 'phase', r.phase, 'goodQty', r.good_qty, 'scrapQty', r.scrap_qty, 'startedAt', r.started_at::text, 'setupDoneAt', r.setup_done_at::text, 'finishedAt', r.finished_at::text)), '[]'::json)
                      from runs r where r.work_order_id = p.id)
         )::text
    into snap;

  for i in 1..2 loop
    no := '163491/' || i;
    insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups, comb_code, qty_in_sheets, sheet_cut, cut_step_id, after_route)
    values ('stk-163491-' || i, p.plant_id, no, p.order_id, 5000, 5000, p.job_type, '163491', 'released', p.created_by, p.sheet_ups, p.comb_code, false, p.sheet_cut, p.cut_step_id, coalesce(p.after_route, ''));
    insert into route_steps (id, work_order_id, seq, center_id, status, split, rework, cut_mult)
    values ('stk-163491-' || i || '-ship', 'stk-163491-' || i, 1, 'ship', 'active', false, false, false);
    insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center, kind, copies, with_logo, operator_name, machine_name, printer_name, customer, order_no, item_code, description, wo_no, dest_wo_no, own_qty, from_stock, created_at)
    values ('stk-163491-' || i, p.plant_id, p.id, 'stk-163491-' || i, i::text, 5000, 'glue', 'ship', 'split', 1, true, 'תם', '', '', p.customer, p.order_no, p.item_code, p.description, '163491', no, 0, case i when 1 then 5000 else 4425 end, last_in + i * interval '1 second');
    insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at)
    values ('stk-163491-' || i, p.plant_id, p.id, 'pallet',
            'משטח ' || i || ' · 5000 יחידות אל ממתין למשלוח · ' || no || ' · מהמלאי במחסן, לפי ספירה (בעלים 3.11)',
            'system', (snap::jsonb || jsonb_build_object('palletChildId', 'stk-163491-' || i))::text, now() + i * interval '1 second');
  end loop;
end $$;
