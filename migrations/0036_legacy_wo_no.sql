-- "פקע ישנה": מספר הפקע במערכת הישנה, ליד הפקע שיובאה.
-- המספור במערכת החדשה נשאר כמו שהוא; הקשר לישנה הוא דרך השדה הזה (ודרך legacy_map).
-- ריק בפקעות שנפתחו במערכת החדשה.
alter table work_orders add column if not exists legacy_no text not null default '';
create index if not exists work_orders_legacy_no_idx on work_orders (plant_id, legacy_no) where legacy_no <> '';
