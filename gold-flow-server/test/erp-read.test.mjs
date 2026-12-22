// Stage 14 slice, the import read (erp-read): a new plant pulls its customers and items from Hashavshevet. These tests hold the SQL
// to an exact allow-list (two reads + the company list), parameterised, with no write word, checked by the same guard the host uses;
// the paging; that a row never reaches a log; and the watch turn that answers a read and sends the page to the site. No real
// Hashavshevet: the SQL side is a recorded fixture (test/fixtures/erp-read-rows.json, invented names).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { checkRead, ERP_READ_COLUMNS, ERP_READ_KINDS, ERP_READ_PATH, ERP_READ_SQL, LIST_COMPANIES, MAX_PAGE, PAGE_SIZE, readLogLine, readSql, runRead, shapeRow } from "../app/src/erp-hashavshevet/erp-read.mjs";
import { GUARD_WORDS, sqlGuard } from "../app/src/erp-hashavshevet/sql-guard.mjs";
import { createQueriesWatch } from "../app/src/erp-hashavshevet/watch.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const fx = JSON.parse(readFileSync(join(root, "test", "fixtures", "erp-read-rows.json"), "utf8"));

/** a recorded SQL side: the company list, then the page of the kind the statement reads */
function fakeQ(rowsOf = (kind) => fx[kind]) {
  const calls = [];
  const q = async (sql, params) => {
    calls.push({ sql, params });
    if (sql === LIST_COMPANIES) return fx.companies;
    const kind = ERP_READ_KINDS.find((k) => sql === readSql(k, "OT2016") || sql === readSql(k, "DEMO2017"));
    if (!kind) throw new Error("not a statement of the allow-list");
    const all = rowsOf(kind);
    return all.slice(params.offset, params.offset + params.limit);
  };
  return { q, calls };
}

test("the SQL is an exact allow-list: two import reads and the company list, nothing else in the file", () => {
  assert.deepEqual(Object.keys(ERP_READ_SQL), ["customers", "items"]);
  assert.deepEqual(ERP_READ_KINDS, ["customers", "items"]);
  assert.ok(Object.isFrozen(ERP_READ_SQL));
  const code = readFileSync(join(root, "app/src/erp-hashavshevet/erp-read.mjs"), "utf8").replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
  const texts = code.match(/`select[\s\S]*?`/gi) ?? [];
  assert.equal(texts.length, 3, "three SQL texts in the file");
});

test("every statement is one SELECT, parameterised by @offset / @limit only, with no write word, and passes the host's guard", () => {
  for (const kind of ERP_READ_KINDS) {
    const q = readSql(kind, "OT2016");
    assert.equal(sqlGuard(q), null, kind);
    assert.match(q.trimStart(), /^select\b/i);
    assert.ok(!q.includes(";"));
    const outside = q.replace(/N?'(?:[^']|'')*'/g, "0");
    for (const w of GUARD_WORDS) assert.ok(!new RegExp(`(?<![\\w])${w}(?![\\w])`, "i").test(outside), `${kind}: no "${w}"`);
    assert.deepEqual([...new Set(q.match(/@\w+/g))].sort(), ["@limit", "@offset"]);
    assert.ok(!q.includes("{db}"), "the company was put in");
  }
  assert.equal(sqlGuard(LIST_COMPANIES), null);
  assert.deepEqual(LIST_COMPANIES.match(/@\w+/g), null);
  // the company is the only thing put into the text, and only a checked name
  for (const bad of ["OT2016]; drop table x --", "a b", "", "x".repeat(65), "OT2016.dbo"]) assert.throws(() => readSql("customers", bad), /not an allowed read/);
  assert.throws(() => readSql("orders", "OT2016"));
  // the columns are hash-query.ps1's own
  const ps = readFileSync(join(root, "..", "public", "hashavshevet", "hash-query.ps1"), "utf8");
  for (const col of ["a.AccountKey", "a.FullName", "a.TaxFileNum", "a.City", "a.Phone", "a.EMail", "a.Address", "a.Agent", "ag.Name", "ct.Details", "m.ItemKey", "m.ItemName", "m.AlterNum", "m.Price", "m.CurrencyCode"])
    assert.ok(ps.includes(col), `${col} is read by hash-query.ps1 already`);
});

test("the site's read is rebuilt from allowed fields; the company must be one this computer listed", () => {
  const two = ["OT2016", "DEMO2017"];
  assert.deepEqual(checkRead({ kind: "customers", page: 2, company: "OT2016", sql: "drop table x", agent: 9 }, two), { kind: "customers", page: 2, company: "OT2016" });
  assert.deepEqual(checkRead({ kind: "items" }, ["OT2016"]), { kind: "items", page: 0, company: "OT2016" }, "one company: that one");
  assert.deepEqual(checkRead({ kind: "items" }, two), { error: "choose-company", companies: two });
  assert.equal(checkRead({ kind: "items" }, []).error, "no-company");
  for (const [a, e] of [
    [{ kind: "orders" }, "kind"],
    [{ kind: "customers", page: -1 }, "page"],
    [{ kind: "customers", page: 1.5 }, "page"],
    [{ kind: "customers", page: MAX_PAGE + 1 }, "page"],
    [{ kind: "customers", company: "OT2016]--" }, "company"],
    [{ kind: "customers", company: "OTHER" }, "company"],
  ])
    assert.equal(checkRead(a, two).error, e, JSON.stringify(a));
});

test("paging: 500 a page, offset by page; a short page is the last; a row keeps only its kind's columns, as strings", async () => {
  const many = Array.from({ length: 1203 }, (_, i) => ({ key: String(10000 + i), name: `לקוח ${i}`, balance: -5 }));
  const { q, calls } = fakeQ(() => many);
  const pages = [];
  for (let page = 0; ; page++) {
    const r = await runRead({ id: `c${page}`, kind: "customers", page, company: "OT2016" }, q);
    assert.equal(r.ok, true);
    pages.push(r);
    if (r.done) break;
  }
  assert.deepEqual(pages.map((p) => [p.rows.length, p.done]), [[500, false], [500, false], [203, true]]);
  const reads = calls.filter((c) => c.sql !== LIST_COMPANIES);
  assert.deepEqual(reads.map((c) => c.params), [{ offset: 0, limit: PAGE_SIZE }, { offset: 500, limit: 500 }, { offset: 1000, limit: 500 }]);
  assert.deepEqual(Object.keys(pages[0].rows[0]), ERP_READ_COLUMNS.customers);
  assert.equal(pages[0].rows[0].balance, undefined, "a column the read did not ask for never goes");
  assert.deepEqual(shapeRow("items", { key: " A1 ", name: null, price: 2.45 }), { key: "A1", name: "", alterNum: "", currency: "", price: "2.45" });
  const failed = await runRead({ id: "x", kind: "customers", page: 0, company: "NOPE" }, q);
  assert.deepEqual(failed, { id: "x", ok: false, error: "company", companies: ["OT2016", "DEMO2017"] });
});

test("a row never reaches a log: only the kind, the page and the count", async () => {
  const { q } = fakeQ();
  const r = await runRead({ id: "c1", kind: "customers", page: 0, company: "OT2016" }, q);
  const line = readLogLine(r);
  assert.equal(line, "customers page 0: 2 rows (last)");
  for (const c of fx.customers) for (const v of Object.values(c)) if (v !== null && String(v).length > 2) assert.ok(!line.includes(String(v)));
});

test("the watch turn answers a read and posts the page to the site, once, and logs only the count", async () => {
  const { q } = fakeQ();
  const posts = [];
  const logs = [];
  let turn = 0;
  const call = async (path, body) => {
    posts.push({ path, body });
    if (path === ERP_READ_PATH) return { ok: true };
    turn++;
    // the site hands the same read twice (a retry): the module answers it once
    return { requests: [], reads: turn <= 2 ? [{ id: "cmd-1", kind: "items", page: 0, company: "OT2016" }] : [], wait: 60 };
  };
  const w = createQueriesWatch({ call, q, version: "0.12.0", log: (code, text) => logs.push(`${code} ${text}`) });
  assert.equal(await w.turn(), 5_000, "after a read the site has the next page soon");
  await w.turn();
  const rows = posts.filter((p) => p.path === ERP_READ_PATH);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].body.rows.map((r) => r.key), ["BOX0001", "GL-00002"]);
  assert.equal(rows[0].body.id, "cmd-1");
  assert.equal(rows[0].body.done, true);
  assert.deepEqual(logs, ["ERP_READ items page 0: 2 rows (last)"]);
  for (const it of fx.items) assert.ok(!logs.join("\n").includes(it.name));
});
