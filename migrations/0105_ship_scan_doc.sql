-- תוך כדי סריקה נפתחת תעודת טיוטה ורואים אותה במשרד (משתמש, 19.10.2026): הטיוטה של הסריקה קשורה לתעודה
alter table ship_scans add column if not exists delivery_id text;
create index if not exists ship_scans_delivery_idx on ship_scans (delivery_id);
