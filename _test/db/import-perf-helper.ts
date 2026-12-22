// Shared by data-import-perf-*.test.ts: a 20,000-row file goes in as 40 batches of 500 through importBatch (what the screen sends).
import assert from "node:assert/strict";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { BATCH, MAX_ROWS, type ImportKind, type ImportRecord } from "@/lib/mes/rules/data-import";

function must<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** a valid Israeli id: 8 digits and the check digit */
export function taxIdOf(i: number): string {
  const base = String(10_000_000 + i).padStart(8, "0");
  for (let d = 0; d < 10; d++) {
    const id = `${base}${d}`;
    let sum = 0;
    for (let k = 0; k < 9; k++) {
      const n = Number(id[k]) * ((k % 2) + 1);
      sum += n > 9 ? n - 9 : n;
    }
    if (sum % 10 === 0) return id;
  }
  throw new Error("no check digit");
}

const make = (kind: ImportKind, i: number): ImportRecord =>
  kind === "customers"
    ? { name: `לקוח בדיקה ${i}`, taxId: taxIdOf(i), customerNo: `T${i}`, city: "חיפה", address: `רחוב ${i}`, phone: "04-1234567", contact: "איש קשר", paymentTerms: "שוטף + 30" }
    : kind === "items"
      ? { code: `T-${i}`, description: `פריט בדיקה ${i}`, customerCode: `K${i}`, details: "פרטים" }
      : { dot: `DOT${100000 + i}`, location: `A-${i % 50}`, strip: i % 2 ? "כן" : "לא", stripLocation: "B" };

const blank = (kind: ImportKind): ImportRecord => (kind === "customers" ? { name: "" } : kind === "items" ? { description: "" } : { dot: "", location: "" });
const rowsOf = (kind: ImportKind, from: number, count: number) => Array.from({ length: count }, (_, k) => ({ n: from + k + 2, rec: { ...blank(kind), ...make(kind, from + k + 1) } }));

export async function perf(kind: ImportKind): Promise<void> {
  const uid = `pf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@t.test`]);
  asUser(uid);
  const me = must(await api.bootstrap({ plantName: "מפעל נפח" }));
  const t0 = performance.now();
  let added = 0;
  let slowest = 0;
  for (let from = 0; from < MAX_ROWS; from += BATCH) {
    const t1 = performance.now();
    const out = must(await api.importBatch({ kind, update: false, dryRun: false, paymentTerms: "מזומן", rows: rowsOf(kind, from, BATCH) })).outcomes;
    slowest = Math.max(slowest, performance.now() - t1);
    added += out.filter((o) => o.status === "added").length;
    const bad = out.find((o) => o.status !== "added");
    if (bad) assert.fail(`batch at ${from}: ${JSON.stringify(bad)}`);
    if ((from / BATCH) % 10 === 9) console.log(`# ${kind}: ${from + BATCH} rows, ${((performance.now() - t0) / 1000).toFixed(1)}s`);
  }
  const secs = (performance.now() - t0) / 1000;
  console.log(`# PERF ${kind}: ${MAX_ROWS} rows in ${secs.toFixed(1)}s (${((secs / MAX_ROWS) * 1000).toFixed(2)} ms/row, slowest batch of ${BATCH}: ${(slowest / 1000).toFixed(2)}s)`);
  assert.equal(added, MAX_ROWS);
  const table = kind;
  assert.equal(Number((await raw(`select count(*)::int as n from ${table} where plant_id = $1`, [me.plantId]))[0]?.n), MAX_ROWS);
  // a second run of the first batch: everything is there, nothing is added twice
  const again = must(await api.importBatch({ kind, update: false, dryRun: false, paymentTerms: "מזומן", rows: rowsOf(kind, 0, BATCH) })).outcomes;
  assert.ok(again.every((o) => o.status === "skipped" && o.exists), "a second run adds nothing");
  assert.equal(Number((await raw(`select count(*)::int as n from ${table} where plant_id = $1`, [me.plantId]))[0]?.n), MAX_ROWS);
}
