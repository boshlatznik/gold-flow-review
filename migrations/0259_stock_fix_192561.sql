-- תיקון מלאי להזמנה (בעלים 22.11, 192561: "המשטחים נמצאים אצל אמג'ד אבל הסריקה נותנת הודעה שהמשטחים נסרקו", ואחרי ההסבר: "כן תתקן").
-- מלאי ההזמנה במסך המשלוחים ובסריקה = מה שיוצר − מה שיצא בתעודות (api/stock.ts). כאן אפשר להוסיף לו כמות שנספרה פעמיים,
-- עם סיבה ותנועה בפקע. ביטול התנועה מבטל את התיקון (undone_at), והשורה נשארת בתיעוד.
create table if not exists stock_fixes (
  id text primary key,
  plant_id text not null references plants(id) on delete cascade,
  order_id text not null references orders(id) on delete cascade,
  work_order_id text references work_orders(id) on delete set null,
  qty integer not null,
  reason text not null default '',
  by_name text not null default '',
  created_at timestamptz not null default now(),
  undone_at timestamptz
);
create index if not exists stock_fixes_order_idx on stock_fixes (order_id) where undone_at is null;

-- 192561, הזמנה 73/051184 (4,000): במלאי 5,000 − 3,724 = 1,276, אבל על המשטחים 2,600. התעודה H192561 (1,324, 25.10)
-- יצאה לפני "החזרה לשטאנץ" של 15.11 (0197) ולא מתוך 5,000 שיוצרו אחריה אצל הספק (כולל 1,160 של 0201), ולכן ירדה פעמיים.
-- +1,324. התאמה מדויקת בלבד: הפקע מהישנה, ההזמנה של 4,000, H192561 עם 1,324 להזמנה, ואין עוד תיקון.
do $$
declare
  w record;
  n integer;
begin
  select wo.id, wo.plant_id, wo.order_id, wo.status into w
  from work_orders wo join orders o on o.id = wo.order_id
  where wo.wo_no = '192561' and wo.legacy_no = '192561' and wo.status = 'released' and o.qty_ordered = 4000 and o.order_no = '73/051184';
  if not found then return; end if;

  select count(*) into n from delivery_stock_moves m join deliveries d on d.id = m.delivery_id
  where m.order_id = w.order_id and d.doc_no = 'H192561' and m.qty = 1324;
  if n <> 1 then return; end if;
  select count(*) into n from stock_fixes where order_id = w.order_id;
  if n <> 0 then return; end if;

  insert into stock_fixes (id, plant_id, order_id, work_order_id, qty, reason, by_name)
  values ('sf-192561-1324', w.plant_id, w.order_id, w.id, 1324,
          'H192561 (1,324, 25.10) יצאה לפני החזרה לשטאנץ של 15.11, ולא מתוך 5,000 שיוצרו אחריה', 'בעלים 22.11');

  insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot)
  select 'sf-192561-1324', w.plant_id, w.id, 'stock',
         'תיקון מלאי (בעלים 22.11): +1,324 להזמנה 73/051184 · H192561 (1,324, 25.10) יצאה לפני החזרה לשטאנץ של 15.11 ונספרה פעמיים · במחסן 1,276 → 2,600, כמו על המשטחים · משטחים 1–3 אצל אמג''ד',
         'system',
         json_build_object(
           'status', w.status,
           'stockFixId', 'sf-192561-1324',
           'steps', (select coalesce(json_agg(json_build_object('id', s.id, 'seq', s.seq, 'centerId', s.center_id, 'status', s.status) order by s.seq), '[]'::json) from route_steps s where s.work_order_id = w.id),
           'runs', '[]'::json
         )::text
  on conflict (id) do nothing;
end $$;
