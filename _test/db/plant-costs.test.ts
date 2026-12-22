// עלות לכל מפעל (הבעלים 9.12.2026: "שכל העלויות יהיו מדידות לכל לקוח (VERCEL / NEON / GIT)"; מיגרציה 0361). נכשל בלי השינוי:
// אין מדידה, אין plant_usage_daily ואין מסך עלויות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import "@/lib/db-scope.server";
import { newScope, runScoped } from "@/lib/db-scope";
import * as api from "@/lib/mes/api";
import { flushUsage, meterAdd, recordRequest } from "@/lib/metering.server";
import { importProvider, useProviderFetch } from "@/lib/mes/metering-import.server";
import { costCsv, costLines, distribute, monthOf, monthRange, plantCost, type UnitPrice } from "@/lib/mes/rules/cost";
import { inviteDays, inviteStatus, looksLikeInvite, unconfirmedAbandoned } from "@/lib/mes/rules/invites";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const id8 = () => crypto.randomUUID().slice(0, 8);

async function newOwner(name: string): Promise<{ userId: string; plantId: string }> {
  const userId = `u-${id8()}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [userId, name, `${userId}@plant.test`]);
  asUser(userId);
  const p = must(await api.bootstrap({ plantName: name }));
  return { userId, plantId: p.plantId };
}

test("rules: cost lines = qty / per × price, by provider; a real bill is split by each plant's share; CSV; month range; invite status and days", () => {
  const prices: UnitPrice[] = [
    { metric: "requests", provider: "vercel", price: 0.6, per: 1_000_000, currency: "USD", note: "" },
    { metric: "db_ms", provider: "neon", price: 0.14, per: 3_600_000, currency: "USD", note: "" },
    { metric: "ai_in_tokens", provider: "ai", price: 3, per: 1_000_000, currency: "USD", note: "" },
  ];
  const c = plantCost("p1", "מפעל", { requests: 2_000_000, db_ms: 7_200_000, ai_in_tokens: 500_000, mails: 3 }, prices);
  assert.deepEqual(c.byProvider, { vercel: 1.2, neon: 0.28, ai: 1.5, other: 0 });
  assert.equal(c.total, 2.98);
  assert.equal(costLines({ mails: 3 }, prices)[0]!.cost, 0, "a metric with no price counts, at 0");
  assert.deepEqual(distribute(100, { a: 3, b: 1 }), { a: 75, b: 25 });
  assert.deepEqual(distribute(10, {}), { "": 10 }, "nothing metered: all on the platform");
  assert.deepEqual(distribute(0, { a: 1 }), {});
  const csv = costCsv("2026-12", [c]);
  assert.ok(csv.startsWith("﻿month,plant_id,plant,metric"));
  assert.ok(csv.includes("2026-12,p1,מפעל,total,,,2.98,USD"));
  assert.deepEqual(monthRange("2026-12"), { from: "2026-12-01", to: "2027-01-01" });
  assert.equal(monthOf("2026-13", new Date("2026-12-09T10:00:00Z")), "2026-12");
  // הזמנות
  const now = new Date("2026-12-09T10:00:00Z");
  assert.equal(inviteStatus({ used_at: null, revoked_at: null, expires_at: "2026-12-16T10:00:00Z" }, now), "active");
  assert.equal(inviteStatus({ used_at: "2026-12-09T09:00:00Z", revoked_at: null, expires_at: "2026-12-16T10:00:00Z" }, now), "used");
  assert.equal(inviteStatus({ used_at: null, revoked_at: "2026-12-09T09:00:00Z", expires_at: "2026-12-01T10:00:00Z" }, now), "revoked");
  assert.equal(inviteStatus({ used_at: null, revoked_at: null, expires_at: "2026-12-09T09:59:00Z" }, now), "expired");
  assert.equal(inviteDays(undefined), 7);
  assert.equal(inviteDays(99), 30);
  assert.equal(inviteDays("3"), 3);
  assert.ok(looksLikeInvite(`inv_${"a".repeat(32)}`));
  assert.ok(!looksLikeInvite("inv_short"));
  assert.ok(unconfirmedAbandoned({ email_verified_at: null, plant_id: null, started_at: "2026-12-08T09:00:00Z" }, now));
  assert.ok(!unconfirmedAbandoned({ email_verified_at: null, plant_id: null, started_at: "2026-12-08T11:00:00Z" }, now));
  assert.ok(!unconfirmedAbandoned({ email_verified_at: "2026-12-08T09:00:00Z", plant_id: null, started_at: "2026-12-01T09:00:00Z" }, now));
});

test("metering: each request is recorded on the plant of its member (requests, function ms, queries, db ms); mails and stored file bytes too; one write per flush; the platform owner's screen shows the month per plant with a breakdown and splits an imported bill; another plant's owner can't open it", async () => {
  const home = await newOwner("מפעל הבית");
  const a = await newOwner("מפעל לקוח א");
  // בקשה של א: כמו ה־middleware ב־src/start.ts
  const scope = newScope();
  await runScoped(async () => {
    asUser(a.userId);
    must(await api.listCustomers());
  }, scope);
  assert.equal(scope.plantId, a.plantId);
  assert.ok(scope.queries > 0, "queries counted in the request");
  recordRequest(scope, 42);
  meterAdd(a.plantId, "mails", 2);
  meterAdd(a.plantId, "blob_put_bytes", 1000);
  meterAdd("", "requests", 1);
  let writes = 0;
  const { control } = await import("@/lib/db");
  (control as { onRows?: (t: string) => void }).onRows = (t: string) => {
    if (/insert into plant_usage_daily/.test(t)) writes += 1;
  };
  try {
    await flushUsage();
  } finally {
    (control as { onRows?: unknown }).onRows = undefined;
  }
  assert.equal(writes, 1, "one statement for the whole buffer");
  const rows = (await raw(`select metric, qty::float as qty from plant_usage_daily where plant_id = $1 order by metric`, [a.plantId])) as { metric: string; qty: number }[];
  const got = Object.fromEntries(rows.map((r) => [r.metric, r.qty]));
  assert.equal(got.requests, 1);
  assert.equal(got.fn_ms, 42);
  assert.equal(got.mails, 2);
  assert.equal(got.blob_put_bytes, 1000);
  assert.ok(got.db_queries! > 0);

  // נפח המסד לכל מפעל (בלחיצה)
  asUser(home.userId);
  must(await api.snapshotStorage());
  const bytes = (await raw(`select qty::float as q from plant_usage_daily where plant_id = $1 and metric = 'db_bytes'`, [a.plantId])) as { q: number }[];
  assert.ok(bytes[0] && bytes[0].q > 0, "plant A has database bytes");

  // מסך בעל הפלטפורמה
  const month = monthOf(undefined);
  await raw(`insert into provider_usage_imports (provider, month, total) values ('vercel', $1, 50)`, [month]);
  const report = must(await api.costReport({ month }));
  const rowA = report.plants.find((p) => p.plantId === a.plantId)!;
  assert.ok(rowA.total > 0);
  assert.ok(rowA.lines.some((l) => l.metric === "requests"));
  assert.ok(rowA.byProvider.vercel! > 0);
  assert.ok(rowA.actual.vercel! > 0, "the imported Vercel bill is split onto plant A by its share");
  assert.ok(report.imports.find((i) => i.provider === "vercel")!.total === 50);
  assert.equal(report.imports.find((i) => i.provider === "neon")!.configured, false, "no key: not configured");
  // מחיר ליחידה
  must(await api.saveUnitPrice({ metric: "mails", price: 0.01, per: 1, note: "test" }));
  assert.ok(must(await api.costReport({ month })).plants.find((p) => p.plantId === a.plantId)!.lines.find((l) => l.metric === "mails")!.cost >= 0.02);
  assert.equal((await api.saveUnitPrice({ metric: "nonsense", price: 1, per: 1, note: "" })).ok, false);
  // ייבוא בלי מפתח — נדחה, ולא נוגעים ברשת
  assert.deepEqual(await api.importUsage({ provider: "vercel", month }), { ok: false, error: "cost.err.notConfigured" });
  // בעלים של מפעל אחר — לא
  asUser(a.userId);
  assert.equal((await api.costReport({ month })).ok, false);
  assert.equal((await api.snapshotStorage()).ok, false);
  const sql = await getSql();
  assert.ok(sql);
});

test("importers (unverified against the real providers, run against a fake): Vercel FOCUS charges summed, Neon consumption × the unit price, GitHub Actions usage; the key is read from the environment only and never stored", async () => {
  const saved = { ...process.env };
  const calls: string[] = [];
  useProviderFetch(async (url, init) => {
    calls.push(url);
    assert.match(String((init?.headers as Record<string, string>)?.Authorization), /^Bearer /);
    if (url.startsWith("https://api.vercel.com/")) return new Response(`{"BilledCost":12.5,"ServiceName":"Functions"}\n{"BilledCost":"2.5","ServiceName":"Blob"}\n`);
    if (url.startsWith("https://console.neon.tech/")) return new Response(JSON.stringify({ projects: [{ periods: [{ consumption: [{ compute_time_seconds: 7200, data_storage_bytes_hour: 730e9 }] }] }] }));
    return new Response(JSON.stringify({ usageItems: [{ product: "Actions", unitType: "Minutes", quantity: 300, netAmount: 2.4 }, { product: "Packages", netAmount: 9 }] }));
  });
  try {
    process.env.VERCEL_USAGE_TOKEN = "fake";
    process.env.NEON_API_KEY = "fake";
    process.env.NEON_PROJECT_ID = "proj";
    process.env.GITHUB_BILLING_TOKEN = "fake";
    process.env.GITHUB_BILLING_ORG = "org";
    const v = await importProvider("vercel", "2026-12");
    assert.equal(v.total, 15);
    assert.deepEqual(v.detail, { Functions: 12.5, Blob: 2.5 });
    const n = await importProvider("neon", "2026-12", { db_ms: 0.14, db_bytes: 0.35 });
    assert.equal(Math.round(n.total * 100) / 100, 0.63, "2 compute hours × 0.14 + 1 GB-month × 0.35");
    const g = await importProvider("github", "2026-12");
    assert.deepEqual([g.total, g.detail.minutes], [2.4, 300]);
    assert.equal(calls.length, 3);
    delete process.env.VERCEL_USAGE_TOKEN;
    await assert.rejects(() => importProvider("vercel", "2026-12"), /not-configured/);
    assert.equal(calls.length, 3, "no call without a key");
    const stored = JSON.stringify(await raw(`select * from provider_usage_imports`));
    assert.ok(!stored.includes("fake"));
  } finally {
    useProviderFetch(null);
    for (const k of ["VERCEL_USAGE_TOKEN", "NEON_API_KEY", "NEON_PROJECT_ID", "GITHUB_BILLING_TOKEN", "GITHUB_BILLING_ORG"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
});
