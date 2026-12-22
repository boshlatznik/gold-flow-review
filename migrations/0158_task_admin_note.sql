-- מחיר רכש: רק לאדמיניסטרציה ולבעלים (בעלים 3.11.2026: "לא מנהלים לא רואים מחיר - רק אדמיניסטרציה"). כל מנהל קורא משימה, ולכן המחיר בשדה נפרד.
-- במשימות הבקשות שכבר נפתחו: המחיר עובר לשדה הזה, ו"עוד אפשרויות" יורדות, כי הן נושאות מחירים.
-- "תאריך אספקה" שנשמר עד עכשיו הוא בעצם תאריך התשלום (בדיקה חיה 3.11: DueDate של שורה בהזמנת רכש), ולכן הוא נמחק: עדיף בלי תאריך מאשר תאריך לא נכון.
alter table tasks add column if not exists admin_note text not null default '';

update tasks t
set
  admin_note = coalesce('מחיר ברכש האחרון: ' || (r.hash_item #>> '{item,price}') || coalesce(' ' || nullif(r.hash_item #>> '{item,currency}', ''), ''), ''),
  description = regexp_replace(
    regexp_replace(
      regexp_replace(t.description, E'(^|\n)כמות ומחיר: ([^ ]+) × [^\n·]*', E'\\1כמות ברכש: \\2 ', 'g'),
      E'(^|\n)(עוד אפשרויות|אפשרויות): [^\n]*', '', 'g'
    ),
    E'(^|\n)תאריך אספקה: [^\n]*', '', 'g'
  )
from material_requests r
where t.id = 'material-' || r.id;

update material_requests set hash_item = jsonb_set(hash_item, '{item,due}', 'null') where hash_item #>> '{item,due}' is not null;
update material_item_index set item = jsonb_set(item, '{due}', 'null') where item ->> 'due' is not null;
