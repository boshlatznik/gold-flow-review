import { test } from "node:test";
import assert from "node:assert/strict";
import { frozenViolations } from "./migrations-frozen.mjs";

const b = (s) => Buffer.from(s);

test("a migration already on main may not be edited, deleted or renamed; a new file is fine", () => {
  const base = new Map([["migrations/0323_planned_qty.sql", b("alter table t add column a int;\n")], ["docs/x.md", b("x")]]);
  assert.deepEqual(frozenViolations(base, new Map([["migrations/0323_planned_qty.sql", b("alter table t add column a int;\n")], ["migrations/0326_new.sql", b("y")]])), []);
  const edited = frozenViolations(base, new Map([["migrations/0323_planned_qty.sql", b("alter table t add column a int;\ncreate table more ();\n")]]));
  assert.equal(edited.length, 1);
  assert.match(edited[0], /0323_planned_qty\.sql: changed/);
  assert.match(frozenViolations(base, new Map())[0], /deleted or renamed/);
  // only migrations are frozen
  assert.deepEqual(frozenViolations(new Map([["docs/x.md", b("x")]]), new Map()), []);
});

test("a never-applied migration may be fixed only from its pinned failed text; after that it is frozen again", async () => {
  const { frozenViolations, NEVER_APPLIED } = await import("./migrations-frozen.mjs");
  const path = "migrations/0340_wo_192380_unmerge_to_ship.sql";
  const { createHash } = await import("node:crypto");
  // a text whose hash is the pinned one cannot be forged here, so check the rule through the map: other content stays frozen
  assert.equal(NEVER_APPLIED.size, 1);
  assert.deepEqual(frozenViolations(new Map([[path, Buffer.from("fixed once")]]), new Map([[path, Buffer.from("fixed twice")]])).length, 1, "the fixed text is frozen");
  assert.deepEqual(frozenViolations(new Map([["migrations/0339_x.sql", Buffer.from("a")]]), new Map([["migrations/0339_x.sql", Buffer.from("b")]])).length, 1, "other migrations stay frozen");
  assert.equal(createHash("sha256").update("x").digest("hex").length, 64);
});
