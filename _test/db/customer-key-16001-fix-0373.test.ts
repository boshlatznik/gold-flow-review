// 16001 (the owner 14.12, decision card "הבא אחרי הלקוח האחרון (12237)"): GOLD FLOW saved 16001 on a new customer's card on 13.12 (after a
// lone 16000 in OT2016); Hashavshevet never opened it. Migration 0373 clears it on that one card of the plant, so the next send picks a
// key in the office's sequence. Nothing on a database without the card; more than one card refuses.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, execSql } from "@/lib/db";

const MIGRATION = readFileSync("migrations/0373_customer_key_16001_clear.sql", "utf8");
const PLANT = "00000000-0000-4000-8000-000000000001";

test("0373: the card with 16001 gets an empty key; other cards and plants keep theirs; no card → nothing; two cards → refuses", async () => {
  await execSql(MIGRATION); // no plant, no card: nothing
  await raw(`insert into plants (id, name) values ($1, 'אות הזהב בדיקה') on conflict (id) do nothing`, [PLANT]);
  const other = (await raw(`select id from plants where id <> $1 limit 1`, [PLANT]))[0] as { id: string } | undefined;
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, 'לקוח לא ובניו', '16001'), ($3, $2, 'לקוח קיים', '12236')`, [a, PLANT, b]);
  if (other) await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, 'מפעל אחר', '16001')`, [crypto.randomUUID(), other.id]);
  await execSql(MIGRATION);
  const key = async (id: string) => ((await raw(`select customer_no from customers where id = $1`, [id]))[0] as { customer_no: string }).customer_no;
  assert.equal(await key(a), "");
  assert.equal(await key(b), "12236");
  if (other) assert.equal(((await raw(`select count(*)::int n from customers where plant_id = $1 and customer_no = '16001'`, [other.id]))[0] as { n: number }).n, 1);
  await execSql(MIGRATION); // again: nothing left to do
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $3, 'כפול א', '16001'), ($2, $3, 'כפול ב', '16001')`, [crypto.randomUUID(), crypto.randomUUID(), PLANT]);
  await assert.rejects(execSql(MIGRATION), /2 cards with 16001/);
});
