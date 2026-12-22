// The customer accounts study in the Hashavshevet connector (the owner 13.12.2026: "B רק אם אתה בטוח ובדקת איך ניראות הטבלאות של לקוחות
// אחרים, ולא תשבש שום דבר!" · "זה יכול להיפתר היום עם תוכנת השרת!"). Read only: every statement is one SELECT that passes the host's
// guard, nothing from the site goes into SQL but a listed company, names read from the database are checked before they are put in,
// personal columns never leave with a value, and the watch turn sends the text to its own path while the log keeps the count only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PERSONAL, runAccountsStudy, SAMPLE, STUDY_KIND, STUDY_PATH, STUDY_SQL, studySql } from "../app/src/erp-hashavshevet/accounts-study.mjs";
import { LIST_COMPANIES } from "../app/src/erp-hashavshevet/erp-read.mjs";
import { GUARD_WORDS, sqlGuard } from "../app/src/erp-hashavshevet/sql-guard.mjs";
import { createQueriesWatch } from "../app/src/erp-hashavshevet/watch.mjs";

/** a recorded SQL side (invented accounts): answers by the statement's own words */
export function studyQ() {
  const calls = [];
  const q = async (sql, params = {}) => {
    calls.push({ sql, params });
    assert.equal(sqlGuard(sql), null, sql);
    if (sql === LIST_COMPANIES) return [{ name: "OT2016" }, { name: "DEMO2017" }];
    if (sql.includes("count(*) as n from [DEMO2017].dbo.Accounts")) throw new Error("Invalid object name");
    if (sql.startsWith("select count(*) as n from [OT2016].dbo.Accounts where SortGroup")) return [{ n: 812 }];
    if (sql.includes("from [OT2016].sys.columns c join [OT2016].sys.types")) return [
      { id: 1, name: "ID", type: "int", len: 4, nullable: false, ident: true, computed: false, dflt: "" },
      { id: 2, name: "AccountKey", type: "varchar", len: 15, nullable: false, ident: false, computed: false, dflt: "" },
      { id: 3, name: "FullName", type: "varchar", len: 50, nullable: true, ident: false, computed: false, dflt: "" },
      { id: 4, name: "SortGroup", type: "int", len: 4, nullable: true, ident: false, computed: false, dflt: "((0))" },
      { id: 5, name: "TaxFileNum", type: "varchar", len: 15, nullable: true, ident: false, computed: false, dflt: "" },
      { id: 6, name: "Pic", type: "image", len: 16, nullable: true, ident: false, computed: false, dflt: "" },
    ];
    if (sql.includes("sys.indexes")) return [{ name: "PK_Accounts", type: "CLUSTERED", pk: true, uq: true, cols: "ID" }];
    if (sql.includes("sys.triggers")) return [{ name: "trAcc", disabled: false, insteadOf: false, code: "create trigger trAcc on Accounts for insert as -- password=hunter2" }];
    if (sql.includes("sys.foreign_keys")) return [];
    if (sql.includes("sys.check_constraints")) return [];
    if (sql.includes("has_perms_by_name")) return [{ who: "PLANT\\goldflow-erp", canInsert: 0, canSelect: 1 }];
    if (sql.includes("c.name like '%AccountKey%'")) return [
      { sch: "dbo", tbl: "Stock", col: "AccountKey", type: "varchar", n: 90000 },
      { sch: "dbo", tbl: "AccountsAddress", col: "AccountKey", type: "varchar", n: 812 },
      { sch: "dbo", tbl: "Bad]Name", col: "AccountKey", type: "varchar", n: 1 },
    ];
    if (sql.includes("sys.tables t join")) return [{ n: 1 }];
    if (sql.startsWith("select top (@n)")) return [{ k: "12009" }, { k: "12008" }];
    if (sql.startsWith("select [AccountKey] as k, count(*) as n from [OT2016].[dbo].[AccountsAddress]")) return [{ k: "12009", n: 1 }, { k: "12008", n: 1 }];
    if (sql.startsWith("select [AccountKey] as k, count(*) as n from [OT2016].[dbo].[Stock]")) return [{ k: "12009", n: 4 }];
    if (sql.startsWith("select SortGroup as g")) return [{ g: 100, n: 800 }, { g: 300, n: 40 }];
    if (sql.startsWith("select count(*) as n, sum(case")) return [{ n: 2, filled: 2, d: sql.includes("[SortGroup]") ? 1 : 2 }];
    if (sql.startsWith("select top 6 cast([SortGroup]")) return [{ v: "100", n: 2 }];
    if (sql.startsWith("select top 6")) throw new Error(`values of a column that must not show them: ${sql}`);
    if (sql.includes("min(AccountKey) as lo")) return [{ n: 700, lo: "10001", hi: "19999" }];
    if (sql.includes("len(AccountKey) as l")) return [{ l: 5, n: 812 }];
    if (sql.startsWith("select top 20")) return [{ k: "19999", g: 100, nextKey: "free" }, { k: "12009", g: 100, nextKey: "free" }];
    if (sql.startsWith("select top 1 cast(a.AccountKey as int) + 1")) return [{ k: 12010 }];
    if (sql.includes("FullName like @name")) return [];
    if (sql.includes("sys.sql_modules m join")) return [];
    if (sql.includes("sys.sequences")) return [];
    throw new Error(`not a statement of the study: ${sql.slice(0, 80)}`);
  };
  return { q, calls };
}

test("every statement of the study is one SELECT with no write word and passes the host's guard", () => {
  const names = { c: "SortGroup", s: "dbo", t: "Stock", keys: "@k0, @k1", order: "a.[ID] desc", noDocs: " and not exists (select 1 from [OT2016].dbo.Stock x where x.AccountKey = a.AccountKey)", where: "SortGroup between 100 and 199" };
  for (const name of Object.keys(STUDY_SQL)) {
    const sql = studySql(name, "OT2016", names);
    assert.equal(sqlGuard(sql), null, name);
    assert.match(sql.trimStart(), /^select\b/i, name);
    const outside = sql.replace(/N?'(?:[^']|'')*'/g, "0");
    for (const w of GUARD_WORDS) assert.ok(!new RegExp(`(?<![\\w])${w}(?![\\w])`, "i").test(outside), `${name}: no "${w}"`);
  }
});

test("only a listed company and checked names go into the text; a fragment from anywhere else is refused", () => {
  for (const bad of ["OT2016]; drop table x --", "a b", "", "OT2016.dbo"]) assert.throws(() => studySql("columns", bad), /not an allowed statement/);
  assert.throws(() => studySql("perAccount", "OT2016", { s: "dbo", t: "x]; drop table y --", c: "AccountKey", keys: "@k0" }), /name t/);
  assert.throws(() => studySql("perAccount", "OT2016", { s: "dbo", t: "Stock", c: "AccountKey", keys: "1) or (1=1" }), /keys/);
  assert.throws(() => studySql("profile", "OT2016", { c: "SortGroup", where: "1=1" }), /where/);
  assert.throws(() => studySql("newest", "OT2016", { order: "a.AccountKey desc, (select 1)" }), /order/);
  assert.throws(() => studySql("idle", "OT2016", { order: "a.AccountKey desc", noDocs: " or 1=1" }), /noDocs/);
  assert.throws(() => studySql("perAccount", "OT2016", { s: "dbo", t: "Stock" }), /was not put in/);
});

test("the study: the company with customers, the column list, triggers masked, related tables by counts, personal values never shown", async () => {
  const { q, calls } = studyQ();
  const r = await runAccountsStudy({ id: "c1" }, q, () => new Date("2026-12-13T18:00:00Z"));
  assert.equal(r.ok, true, r.error);
  assert.equal(r.company, "OT2016");
  const t = r.text;
  assert.match(t, /company OT2016: 812 customer accounts/);
  assert.match(t, /company DEMO2017: no dbo\.Accounts/);
  assert.match(t, /1 ID int 4 NOT NULL IDENTITY/);
  assert.match(t, /password=\*\*\*/);
  assert.doesNotMatch(t, /hunter2/);
  assert.match(t, /insert=0 select=1/);
  assert.match(t, /dbo\.AccountsAddress\.AccountKey : 2\/2 \(1-1\) \| 2\/2 \(1-1\)/);
  assert.match(t, /dbo\.Stock\.AccountKey : 1\/2 \(0-4\)/);
  assert.doesNotMatch(t, /Bad\]Name\.AccountKey :/, "a name that can't be bracketed safely is listed, never compared");
  // the newest are by the identity column, and the sample has SAMPLE accounts
  assert.ok(calls.some((c) => c.sql.includes("order by a.[ID] desc") && c.params.n === SAMPLE));
  assert.match(t, /SortGroup: newest 2\/2 d=1 \['100'x2\]/);
  assert.match(t, /FullName: newest 2\/2 d=2 \(personal: values not shown\)/);
  assert.match(t, /TaxFileNum: newest 2\/2 d=2 \(personal: values not shown\)/);
  assert.match(t, /Pic \(image\): not compared/);
  assert.match(t, /GOLD FLOW would pick \(before keys already on GOLD FLOW cards\): 12010/);
  assert.match(t, /no account with this tax id or a name with לקוח לא/);
  assert.ok(PERSONAL.test("FullName") && PERSONAL.test("TaxFileNum") && PERSONAL.test("EMail") && !PERSONAL.test("SortGroup"));
  // a company the site asked that this computer doesn't have
  assert.deepEqual(await runAccountsStudy({ id: "c2", company: "OTHER" }, q), { id: "c2", ok: false, error: "company" });
});

test("the watch turn: a study command goes to the study, its text to /api/server/erp-study, the log only the line count", async () => {
  const { q } = studyQ();
  const posted = [];
  const call = async (path, body) => {
    posted.push({ path, body });
    return path.endsWith("/watch") ? { requests: [], reads: [{ id: "s1", kind: STUDY_KIND, page: 0, company: "" }], wait: 60 } : { ok: true };
  };
  const logs = [];
  const w = createQueriesWatch({ call, q, version: "0.17.0", log: (c, t) => logs.push(`${c} ${t}`) });
  await w.turn();
  assert.deepEqual(posted.map((p) => p.path), ["/api/server/hash-query/watch", STUDY_PATH]);
  assert.equal(posted[1].body.id, "s1");
  assert.equal(posted[1].body.ok, true);
  assert.match(posted[1].body.text, /=== E\. customer keys 10000-19999 ===/);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /^ERP_STUDY accounts study of OT2016: \d+ lines$/);
  assert.equal(w.counts.studies, 1);
});
