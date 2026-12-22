-- Order intake: the index (INTAKE-E step 3, owner 30.11.2026: "לולאת למידה ואינדקס שחוסך זמן וקרדיט"). Additive only.
--
-- customer_item_memory.fill: besides OUR item code, what the office last saved on the line for the same key (the customer's code, or
-- the description): the line's spec (die, material, sizes…), its details and its unit price, and how many saves in a row confirmed
-- exactly those values ("count"), with the order that confirmed them last ("order", "at"). The last confirmed value wins: other values
-- replace it and the count starts again at 1. The next read of that customer fills only what the document left empty, marked
-- "from history" on the draft. NULL = nothing learned yet (rows from before this migration). The code works without this column:
-- it reads and writes the memory as before until the migration runs.
set local lock_timeout = '5s';

alter table customer_item_memory add column if not exists fill jsonb;
