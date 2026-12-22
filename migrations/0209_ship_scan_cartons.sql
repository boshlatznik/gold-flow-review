-- סריקת קרטונים בלי שלט משטח (בעלים 16.11.2026: "אני רוצה לסרוק ארגזים ללא שילוט משטח לתעודת משלוח, מצב זה יסרוק את כל הקרטונים לתעודה אחת";
-- "הכמות נמצאת על משטח שהגיע לממתין למשלוח. לוקחים כמות מתוך משטח קיים - זה מוריד את הכמות במשטח").
-- טיוטת קרטונים: אחת למחסנאי וללקוח (order_key = 'cartons|' || לקוח), mode = 'cartons'.
alter table ship_scans add column if not exists mode text not null default 'pallets';

-- הקרטונים שבטיוטה: כל קרטון פעם אחת בכל המפעל (box_id), ומאיזה משטח בממתין למשלוח הוא נלקח
create table if not exists ship_scan_boxes (
  box_id text primary key references box_labels(id) on delete cascade,
  scan_id text not null references ship_scans(id) on delete cascade,
  plant_id text not null,
  wo_id text not null references work_orders(id) on delete cascade,
  qty integer not null,
  added_at timestamptz not null default now()
);
create index if not exists ship_scan_boxes_scan_idx on ship_scan_boxes (scan_id, added_at);
create index if not exists ship_scan_boxes_wo_idx on ship_scan_boxes (wo_id);

-- הקרטונים שיצאו בכל תעודה: מאיזה משטח (pallet_wo_id), ובאיזו תת־פק״ע יצאו (wo_id — החלק שנחתך מהמשטח, או המשטח כולו כשלקחו את כולו).
-- תעודה מבוטלת: הקרטונים חוזרים לממתין, בתת־הפק״ע שנחתכה
create table if not exists delivery_boxes (
  delivery_id text not null references deliveries(id) on delete cascade,
  box_id text not null references box_labels(id) on delete cascade,
  plant_id text not null,
  pallet_wo_id text not null,
  wo_id text not null,
  qty integer not null,
  primary key (delivery_id, box_id)
);
create index if not exists delivery_boxes_box_idx on delivery_boxes (box_id);
