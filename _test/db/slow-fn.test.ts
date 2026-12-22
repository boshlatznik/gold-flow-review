// מפרט 05A (22.11.2026): פעולות שרת איטיות בשם קריא, אזהרה ל־Sentry רק לאיטיות אמיתית, מעקב דפדפן בלי כתובות עם נתונים, וצילום pg_stat_statements.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw } from "@/lib/db";
import { SLOW_LOG_MS, SLOW_REPORT_MS, classifySlow, createReportLimiter, fnLabel, isLongPoll, slowLogLine } from "@/lib/error-report/slow";
import { redactSpanDescription, scrubTransaction } from "@/lib/error-report/scrub";
import { snapshotQueryStats } from "@/lib/mes/query-stats.server";

test("function labels: the file and the function, with the folder for api.ts; the compiler's handler suffix is dropped", () => {
  assert.equal(fnLabel({ filename: "src/lib/mes/api/hash-query.ts", name: "hashReport_createServerFn_handler" }), "hash-query.hashReport");
  assert.equal(fnLabel({ filename: "src/lib/mes/api/orders.ts", name: "createOrder" }), "orders.createOrder");
  assert.equal(fnLabel({ filename: "src/modules/purchasing/api.ts", name: "purchaseToday" }), "purchasing.api.purchaseToday");
  assert.equal(fnLabel({ filename: "src\\lib\\mes\\api\\mail.ts", name: "a b" }), "mail.a_b", "windows paths and odd characters");
  assert.equal(fnLabel({ filename: "src/lib/mes/foo.server.ts", name: "x" }), "foo.x");
});

test("slow functions: nothing under 3 s, a log line from 3 s, a Sentry warning only above 15 s and only for functions that are not long polls", () => {
  assert.equal(classifySlow("orders.createOrder", SLOW_LOG_MS - 1), "none");
  assert.equal(classifySlow("orders.createOrder", SLOW_LOG_MS), "log");
  assert.equal(classifySlow("orders.createOrder", SLOW_REPORT_MS), "log", "exactly 15 s is still only a log");
  assert.equal(classifySlow("orders.createOrder", SLOW_REPORT_MS + 1), "report");
  assert.equal(classifySlow("orders.createOrder", Number.NaN), "none");
  // המתנה בכוונה לחשבשבת (18–20 שניות): נרשמת ביומן, לא נשלחת כאזהרה
  for (const label of ["hash-query.hashReport", "materials.findMaterialItem", "mail.hashCheckProposal", "purchasing.api.purchaseToday"]) {
    assert.equal(isLongPoll(label), true, label);
    assert.equal(classifySlow(label, 20_000), "log", label);
  }
  assert.equal(isLongPoll("hash-reconcile.apply"), false);
  assert.equal(classifySlow("order-read.readOrder", 112_000), "report", "the 112 s function is reported");
});

test("the slow-function log line carries the hash id and the readable name, and a report is limited to one per function per window", () => {
  const line = JSON.parse(slowLogLine({ id: "9f2c", label: "orders.createOrder", ms: 4321.6, plant: "p-1", status: "ok" }));
  assert.deepEqual(line, { t: "slow-fn", id: "9f2c", fn: "orders.createOrder", ms: 4322, plant: "p-1", status: "ok" });
  let now = 1_000_000;
  const may = createReportLimiter(10 * 60_000, () => now);
  assert.equal(may("a.x"), true);
  assert.equal(may("a.x"), false);
  assert.equal(may("b.y"), true, "another function");
  now += 10 * 60_000;
  assert.equal(may("a.x"), true, "after the window");
});

test("browser tracing: a span URL loses its query (a GET server function carries its data there), and span data keeps only method and status", () => {
  assert.equal(redactSpanDescription("GET /_serverFn/abc123?payload=%7B%22customer%22%3A%22X%22%7D"), "GET /_serverFn/abc123");
  assert.match(redactSpanDescription("GET https://other.test/api/x?token=1"), /^GET (other\.test)?\/api\/x$/, "no query, whatever the host rule");
  assert.equal(redactSpanDescription("Order 190814 for customer@x.test"), "Order [n] for [email]");
  const event = scrubTransaction(
    {
      type: "transaction",
      transaction: "/lookup/1b9d6bcd",
      request: { url: "https://gold-mes.vercel.app/lookup?q=190814", headers: { "User-Agent": "UA" } },
      contexts: { trace: { trace_id: "t", span_id: "s", data: { "url.full": "https://x/?q=1", "http.response.status_code": 200, "sentry.op": "pageload" } } },
      spans: [
        { span_id: "1", trace_id: "t", start_timestamp: 1, description: "GET /_serverFn/f1?payload=secret", data: { "http.url": "https://x/_serverFn/f1?payload=secret", "http.method": "GET", "http.response.status_code": 200 } },
      ],
    } as never,
    { plant: "p", role: "manager:owner", screen: "/lookup" },
  );
  assert.equal(event.transaction, "/lookup/:x");
  assert.deepEqual(event.request, { headers: { "User-Agent": "UA" } });
  assert.deepEqual(event.contexts?.trace?.data, { "http.response.status_code": 200, "sentry.op": "pageload" });
  assert.equal(event.spans?.[0]?.description, "GET /_serverFn/f1");
  assert.deepEqual(event.spans?.[0]?.data, { "http.method": "GET", "http.response.status_code": 200 });
  assert.deepEqual(event.tags, { plant: "p", role: "manager:owner", screen: "/lookup" });
});

test("pg_stat_statements snapshot: skipped without the extension, stored with it, 60 days kept", async () => {
  const { getSql } = await import("@/lib/db");
  const real = await getSql();
  assert.deepEqual(await snapshotQueryStats(real), { skipped: "pg_stat_statements is not installed" }, "PGlite has no extension");
  assert.equal(((await raw("select count(*)::int as n from query_stats_snapshots"))[0] as { n: number }).n, 0, "the table exists (migration 0268)");

  // מסד דמה עם התוסף: השורות נשמרות כ־JSON, והישנות נמחקות
  const rows = [{ queryid: "1", calls: 5, total_ms: 99.5, mean_ms: 19.9, rows: 10, blks_read: 3, query: "select * from work_orders where plant_id = $1" }];
  const calls: string[] = [];
  const fake = Object.assign(
    async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push(strings.join("?") + JSON.stringify(values));
      return [];
    },
    { query: async (text: string) => (/pg_extension/.test(text) ? [{ ok: 1 }] : rows) },
  );
  assert.deepEqual(await snapshotQueryStats(fake as never), { stored: 1 });
  assert.match(calls[0]!, /insert into query_stats_snapshots/);
  assert.match(calls[0]!, /select \* from work_orders where plant_id = \$1/);
  assert.match(calls[1]!, /delete from query_stats_snapshots/);
  assert.match(calls[1]!, /\[60\]/);
  // תקלה במסד לא מפילה את הצילום הלילי
  const broken = Object.assign(async () => [], { query: async () => { throw new Error("boom"); } });
  assert.deepEqual(await snapshotQueryStats(broken as never), { skipped: "boom" });
});

test("wiring: the timing middleware runs before error reporting, the pool is capped and attached, tracing is 5 % with no propagation", () => {
  assert.match(readFileSync("src/start.ts", "utf8"), /functionMiddleware: \[recoverFromSkew, timeServerFns, reportFunctionErrors\]/);
  const db = readFileSync("src/lib/db.ts", "utf8");
  assert.match(db, /max: 5, idleTimeoutMillis: 10_000/);
  assert.match(db, /attachDatabasePool\(pool\)/);
  const sdk = readFileSync("src/lib/error-report/browser-sdk.ts", "utf8");
  assert.match(sdk, /TRACES_SAMPLE_RATE = 0\.05/);
  assert.match(sdk, /tracePropagationTargets: \[\]/);
  assert.match(sdk, /beforeSendTransaction/);
  assert.match(readFileSync("src/lib/mes/control-api.ts", "utf8"), /snapshotQueryStats/);
});
