// Stage 14: the Hashavshevet queries (docs/specs/gold-flow-server.md §4, §10), a read-only port of public/hashavshevet/hash-query.ps1
// in watch mode. Made-up rows only: the SQL here is a stand-in. These tests hold the port to the old script's own statements, every
// statement to the read-only guard (the module's and the host's lists are one), and the watch loop to "hashes only, never a row".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { canonical, digest, syncDecision } from "../app/src/erp-hashavshevet/parity.mjs";
import { idList, itemLike, itemNorm, KINDS, likeOf, pickItemKeys, psInt, psStr, psTrue, runQuery, tryInt } from "../app/src/erp-hashavshevet/queries.mjs";
import { GUARD_WORDS, sqlGuard } from "../app/src/erp-hashavshevet/sql-guard.mjs";
import { createQueriesWatch, MAX_AGE_MS, MAX_PER_TURN } from "../app/src/erp-hashavshevet/watch.mjs";
import { createSupervisor } from "../app/src/supervisor.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, "..", "..");
const ps1 = readFileSync(join(repo, "public", "hashavshevet", "hash-query.ps1"), "utf8");
const ws = (s) => s.replace(/\s+/g, " ").trim();

/** a row that lets every branch go on (made up: no real customer, item or document) */
const ROW = { id: 5, type: 6, agent: 3, itemKey: "BOX1640", alterNum: "", ExportAddr: 7, key: "19001", v: 1 };

/** every statement the port sends, over all kinds and their branches */
async function allStatements() {
  const seen = [];
  const q = async (sql) => {
    seen.push(sql);
    if (/from ExportAdress e where e\.ID = @ea/.test(sql)) throw new Error("Invalid column name 'ID'.");
    return [{ ...ROW }];
  };
  const params = { q: "box 1640", key: "BOX1640", id: 5, group: "notes", from: "2026-11-01", to: "2026-11-30", ids: [5, 6], codes: ["BOX1640", "BOX1641"], all: true, account: "" };
  for (const kind of KINDS) await runQuery(kind, params, 0, { q });
  await runQuery("customer", { key: "19001" }, 9, { q });
  await runQuery("search", { q: "x" }, 0, { q, now: () => new Date(2028, 1, 29) });
  return seen;
}

/** the old script's statements, with its own variables expanded and the run-time lists left as holes */
function oldTemplates() {
  const groups = Object.fromEntries([...ps1.matchAll(/^\s+(\w+)\s+= "([\d,]+)"$/gm)].map((m) => [m[1], m[2]]));
  const defs = {};
  for (const m of ps1.matchAll(/^\$(\w+) = "([\s\S]*?)"\s*$/gm)) defs[m[1]] = m[2];
  const HOLE = "\u0000";
  defs.AllTypes = HOLE;
  const expand = (s) => {
    for (let i = 0; i < 10; i++) {
      const next = s.replace(/\$\(\$Groups\.(\w+)\)/g, (_, g) => groups[g]).replace(/\$(\w+)\b/g, (m0, name) => (name in defs ? defs[name] : m0));
      if (next === s) break;
      s = next;
    }
    return s;
  };
  const holes = (s) => {
    let out = "";
    for (let i = 0; i < s.length; i++) {
      if (s[i] === "$" && s[i + 1] === "(") {
        let depth = 0;
        let j = i + 1;
        for (; j < s.length; j++) {
          if (s[j] === "(") depth++;
          else if (s[j] === ")" && --depth === 0) break;
        }
        out += HOLE;
        i = j;
      } else if (s[i] === "$" && /\w/.test(s[i + 1] ?? "")) {
        let j = i + 1;
        while (j < s.length && /\w/.test(s[j])) j++;
        out += HOLE;
        i = j - 1;
      } else out += s[i];
    }
    return out;
  };
  const body = ps1.slice(ps1.indexOf("function DcLow"), ps1.indexOf("# ---------- בדיקה ידנית"));
  return [...body.matchAll(/(?:Query|Scalar) "([^"]*)"/g)].map((m) => {
    const t = ws(holes(expand(m[1])));
    const re = new RegExp(`^${t.split(HOLE).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[\\w@,-]*")}$`);
    return { text: t, re };
  });
}

test("the port sends the old script's own statements: every one it sends is one of hash-query.ps1's, and it sends every one of them", async () => {
  // 1.16.0 (PR 541) changed only the self-update, the rollback and the logging of empty catches, no statement: the port still matches
  // 1.17.0 (15.12, credit invoice "Invalid column name 'BarCode'"): the read-only itemfull kind, ported below
  assert.match(ps1, /\$Version = "1\.17\.0"/, "ported from hash-query.ps1 1.17.0: a newer script needs the port looked at again");
  const sent = [...new Set((await allStatements()).map(ws))];
  const olds = oldTemplates();
  assert.ok(olds.length >= 40, `the old script's statements were found (${olds.length})`);
  for (const s of sent) assert.ok(olds.some((o) => o.re.test(s)), `not one of the old script's statements:\n${s}`);
  for (const o of olds) assert.ok(sent.some((s) => o.re.test(s)), `the port never sends:\n${o.text}`);
});

test("every statement of the port passes the read-only guard; the guard refuses writes, a second statement, comments and outside reach", async () => {
  for (const s of await allStatements()) assert.equal(sqlGuard(s), null, s.slice(0, 120));
  for (const bad of [
    "update Stock set Status = 1",
    "select 1; drop table Stock",
    "select * into #t from Stock",
    "select 1 -- x",
    "select /* */ 1",
    "with x as (select 1 as a) delete from Stock",
    "select * from openrowset('a','b','c')",
    "select 1 exec xp_cmdshell 'dir'",
    "select 'open",
    "select 1 set transaction isolation level serializable",
    "SELECT 1 WAITFOR DELAY '0:0:5'",
    "",
  ])
    assert.notEqual(sqlGuard(bad), null, bad);
  assert.equal(sqlGuard("select a from T where n = 'drop; -- set'"), null, "words inside a literal are text");
  // the host checks the same list again before it runs anything (host/src/Erp/ErpSql.cs)
  const cs = readFileSync(join(here, "..", "host", "src", "Erp", "ErpSql.cs"), "utf8");
  const block = cs.slice(cs.indexOf("public static readonly string[] Words"), cs.indexOf("};", cs.indexOf("public static readonly string[] Words")));
  assert.deepEqual([...block.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]), GUARD_WORDS, "one word list in the module and the host");
});

test("PowerShell's conversions, as the old script relies on them", () => {
  assert.equal(psInt(null), 0);
  assert.equal(psInt(""), 0);
  assert.equal(psInt("12"), 12);
  assert.equal(psInt(" 7 "), 7);
  assert.equal(psInt(2.5), 2, "half to even");
  assert.equal(psInt(3.5), 4);
  assert.equal(psInt("12.6"), 13);
  assert.throws(() => psInt("abc"));
  assert.equal(psStr(null), "");
  assert.equal(psStr(true), "True");
  assert.equal(psStr(5), "5");
  assert.equal(psTrue(""), false);
  assert.equal(psTrue(0), false);
  assert.equal(psTrue("0"), true, "a non-empty string is true");
  assert.equal(tryInt(" 12 "), 12);
  assert.equal(tryInt("12a"), null);
  assert.equal(tryInt("99999999999"), null);
  assert.equal(likeOf("  קליית חממה 1993 "), "%קליית%חממה%1993%");
  assert.equal(likeOf("50%_[x]"), "%50[%][_][[]x]%");
  assert.equal(itemNorm("Dot-166067"), "166067");
  assert.equal(itemNorm("BOX 1640"), "box1640");
  assert.equal(itemLike("BOX1640"), "%box%1640%");
  assert.deepEqual(pickItemKeys("box1640", [{ itemKey: "BOX-1640" }, { itemKey: "BOX16400" }]), ["BOX-1640"], "the same key in another spelling");
  assert.deepEqual(pickItemKeys("A1", [{ itemKey: "X", alterNum: "a-1" }]), ["X"], "an alternative key");
  assert.deepEqual(pickItemKeys("zz", [{ itemKey: "ONLY" }]), ["ONLY"], "the one item found");
  assert.deepEqual(pickItemKeys("zz", [{ itemKey: "A" }, { itemKey: "B" }]), [], "else the site offers a choice");
  assert.equal(idList([{ id: 3 }, { id: "3" }, { id: 4 }, {}]), "3,4,0", "distinct, in order; a missing id is 0 as [int]$null");
  assert.equal(idList([]), "0");
});

test("the answers' shapes and scopes, as the old script's: an agent's view, the hidden balance, the refusals", async () => {
  const q = async () => [{ ...ROW, agent: 4, balance: -50, balanceCur: 3 }];
  const mine = await runQuery("customer", { key: "19001" }, 4, { q });
  assert.deepEqual(mine.scope, [{ full: 1 }], "his own customer");
  assert.equal(mine.accounts[0].balance, -50);
  const notMine = await runQuery("customer", { key: "19001" }, 9, { q });
  assert.deepEqual(notMine.scope, [{ full: 0 }]);
  assert.equal(notMine.accounts[0].balance, null, "not his card: no balance");
  assert.equal(notMine.accounts[0].balanceCur, null);
  assert.deepEqual(await runQuery("customer", { key: "x" }, 0, { q: async () => [] }), { accounts: [], docs: [], lines: [], scope: [{ full: 0 }] });
  await assert.rejects(runQuery("agents", {}, 3, { q }), /all scope only/);
  await assert.rejects(runQuery("purchasing", { from: "2026-11-01" }, 3, { q }), /all scope only/);
  await assert.rejects(runQuery("purchasing", { from: "1.11.2026" }, 0, { q }), /not recognized/);
  await assert.rejects(runQuery("docs", { group: "wat" }, 0, { q }), /unknown group/);
  assert.ok(await runQuery("docs", { group: "Notes", from: "2026-11-01", to: "2026-11-02", key: "" }, 0, { q }), "a group in any case, as a hashtable");
  await assert.rejects(runQuery("drop", {}, 0, { q }), /unknown kind drop/);
  const asked = [];
  const lines = await runQuery("lines", { ids: Array.from({ length: 50 }, (_, i) => i + 1).concat([-1, 0]) }, 0, { q: async (sql) => (asked.push(sql), []) });
  assert.deepEqual(lines, { lines: [] });
  assert.match(asked[0], /m\.ID in \(1,2,3,.*,40\)/, "at most 40 lines, none below 1");
  assert.deepEqual(await runQuery("lines", { ids: [] }, 0, { q }), { lines: [] }, "no id: no statement");
  // DebitCredit's low value is read once per module life
  let dc = 0;
  const cache = {};
  const dq = async (sql) => (/min\(DebitCredit\)/.test(sql) ? (dc++, [{ v: 1 }]) : []);
  await runQuery("debts", {}, 0, { q: dq, cache });
  await runQuery("debts", {}, 0, { q: dq, cache });
  assert.equal(dc, 1);
});

test("the digest: keys in any order give one hash; a part's rows and short hash say where a difference is", () => {
  assert.equal(canonical({ b: 1, a: [true, null, "x"], c: undefined }), '{"a":[true,null,"x"],"b":1}');
  const a = digest("agents", { agents: [{ no: 1, name: "א" }] });
  assert.deepEqual(digest("agents", { agents: [{ name: "א", no: 1 }] }), a);
  assert.equal(a.parts.agents.n, 1);
  assert.match(a.parts.agents.h, /^[0-9a-f]{12}$/);
  assert.match(a.hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(syncDecision(false, null, 0), { start: false, waitMs: null });
  assert.deepEqual(syncDecision(true, null, 0), { start: true, waitMs: null });
  assert.deepEqual(syncDecision(true, 1000, 31_000), { start: false, waitMs: 30_000 }, "at most once a minute, as the old script");
});

test("the watch loop: hashes only to the site, at most 20 a turn, old copies skipped, the import only counted, a failed call keeps its reports", async () => {
  let t = Date.parse("2026-12-08T08:00:00Z");
  const bodies = [];
  const queue = [];
  let failNext = false;
  const reqs = (n, at = t) => Array.from({ length: n }, (_, i) => ({ id: crypto.randomUUID(), at, params: { kind: "agents" }, agent: 0, i }));
  const w = createQueriesWatch({
    call: async (_path, body) => {
      if (failNext) {
        failNext = false;
        throw new Error("offline");
      }
      bodies.push(structuredClone(body));
      return { requests: queue.splice(0), sync: body.__sync ?? false, wait: 90 };
    },
    q: async () => [{ no: 1, name: "סוכן בדיקה", active: true }],
    version: "0.10.0",
    now: () => t,
  });
  queue.push(...reqs(25), ...reqs(2, t - MAX_AGE_MS - 1));
  assert.equal(await w.turn(), 0, "answered: call again at once");
  assert.equal(w.counts.answered, MAX_PER_TURN);
  assert.equal(w.counts.skipped, 7, "5 over the limit and 2 too old");
  failNext = true;
  assert.equal(await w.turn(), 60_000, "the site did not answer: wait a minute");
  assert.equal(await w.turn(), 90_000, "the reports went with the next call; then the site's wait");
  const withReports = bodies.find((b) => b.reports.length);
  assert.equal(withReports.reports.length, MAX_PER_TURN, "all of them, after the failed call");
  for (const r of withReports.reports) assert.deepEqual(Object.keys(r).sort(), ["hash", "id", "kind", "ms", "ok", "parts"]);
  assert.ok(!JSON.stringify(bodies).includes("סוכן בדיקה"), "no row value in any call");
  // an id seen once is never answered again
  const again = reqs(1);
  queue.push(again[0]);
  await w.turn();
  queue.push(again[0]);
  await w.turn();
  assert.equal(w.counts.answered, MAX_PER_TURN + 1);
});

test("the watch loop's sync: once a minute at most, counted as 'would start', never started", async () => {
  let t = 0;
  let sync = true;
  const w = createQueriesWatch({ call: async () => ({ requests: [], sync, wait: 30 }), q: async () => [], version: "x", now: () => t });
  await w.turn();
  t += 20_000;
  await w.turn();
  t += 50_000;
  await w.turn();
  assert.equal(w.counts.syncSeen, 3);
  assert.equal(w.counts.syncWould, 2, "the second was inside the minute");
  sync = false;
  t += 120_000;
  await w.turn();
  assert.equal(w.counts.syncWould, 2);
});

test("the core's way to the host: a module's read goes out only where onSql is given, the answer comes back to that module only", async (t) => {
  const fixtures = join(here, "fixtures", "modules");
  const quiet = { info() {}, warn() {}, error() {} };
  const asked = [];
  let sup;
  sup = createSupervisor({
    modules: [{ name: "erp-hashavshevet", file: join(fixtures, "sql.mjs") }],
    log: quiet,
    onSql: (name, msg) => {
      asked.push({ name, ...msg });
      setTimeout(() => sup.sqlResult({ t: "sql-result", module: name, id: msg.id, ok: true, rows: [{ no: 1 }] }), 10);
    },
  });
  sup.start();
  t.after(() => sup.stop());
  const until = Date.now() + 8000;
  while (sup.states()["erp-hashavshevet"]?.state !== "running" && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(sup.states()["erp-hashavshevet"].rows, [{ no: 1 }]);
  assert.equal(asked.length, 1);
  assert.deepEqual(asked[0].params, { s: { t: "int", v: 1 }, name: { t: "str", v: "x" } }, "typed as the old script bound them");

  // the main service has no onSql: the read is refused, nothing goes out
  const main = createSupervisor({ modules: [{ name: "erp-hashavshevet", file: join(fixtures, "sql.mjs") }], log: quiet });
  main.start();
  t.after(() => main.stop());
  const until2 = Date.now() + 8000;
  while (main.states()["erp-hashavshevet"]?.state !== "failed" && Date.now() < until2) await new Promise((r) => setTimeout(r, 50));
  assert.match(main.states()["erp-hashavshevet"].why, /no SQL in this service/);
});

test("the core: only the ERP service forwards a read, only for the ERP module, and never logs it", () => {
  const core = readFileSync(join(here, "..", "app", "src", "core.mjs"), "utf8");
  assert.match(core, /onSql: service === "erp" \?/, "the main service gives no way to SQL");
  assert.match(core, /if \(!ERP_MODULES\.includes\(name\)\) return supervisor\.sqlResult/, "and only for the ERP module");
  assert.match(core, /msg\?\.t === "sql-result" && service === "erp"/);
  const fwd = core.slice(core.indexOf("onSql:"), core.indexOf("} : null,"));
  assert.ok(!/log\./.test(fwd), "the statement and its values are not logged");
});
