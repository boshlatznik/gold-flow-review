// אשף פתיחת פקע (rules/job-wizard.ts): יוצר בדיוק מה שמסך הפתיחה ומסך השחרור יוצרים, ובודק כל שלב לפני הבא.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { israelYmd } from "@/lib/mes/rules/dates";
import {
  canReach,
  emptyDraft,
  firstInvalid,
  grossFromWaste,
  lineFromRow,
  parseDraft,
  reviewRows,
  runWizard,
  stepErrors,
  withLine,
  withSource,
  wizardCalls,
  wizardQty,
  type WizardApi,
  type WizardDraft,
  type WizardLine,
} from "@/lib/mes/rules/job-wizard";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();

async function plant() {
  const uid = `wz-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל ייצור", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל אשף" }));
}
let seq = 0;
async function line(customer: string, itemCode: string, qty: number, gross: number): Promise<WizardLine> {
  const jobNo = String(760000 + Math.floor(Math.random() * 30000) + ++seq);
  const { id } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode, description: "קופסה מודפסת", qty, gross, dueDate: DAY } as never));
  const row = must(await api.listOpenOrders()).find((r) => r.id === id);
  assert.ok(row, "the line waits on the open screen");
  return lineFromRow(row);
}

const API: WizardApi = {
  advanceOrder: (data) => api.advanceOrder(data as never) as never,
  saveReleaseLine: (data) => api.saveReleaseLine(data as never) as never,
  saveRoute: (data) => api.saveRoute(data as never) as never,
};

/** מה שנוצר: הפקע, השורה והתהליך — בלי מזהים, מספרים וזמנים */
async function shape(woId: string) {
  const wo = (await raw(`select qty, gross_qty, qty_in_sheets, sheet_cut, sheet_ups, job_type, status, linked, order_id from work_orders where id = $1`, [woId]))[0] as Record<string, unknown>;
  const order = (await raw(`select per_sheet, qty_for_wo, gross_qty, job_type, center_traits, station_notes from orders where id = $1`, [wo.order_id]))[0];
  const steps = await raw(`select seq, center_id, status from route_steps where work_order_id = $1 order by seq`, [woId]);
  const { order_id: _o, ...rest } = wo;
  void _o;
  return { wo: rest, order, steps };
}

/** המסלול הקיים, כמו שמשתמש עושה אותו: "העבר לשחרור" במסך הפתיחה, שמירת השורה במסך השחרור, ותהליך */
async function oldPath(l: WizardLine, o: { qty: number; gross: number; places: number; cut: number; centers: string[]; sourceWoId?: string; jobType?: string }) {
  const { id: woId } = must(await api.advanceOrder({ orderId: l.id, qty: o.qty, gross: o.gross, jobType: o.jobType ?? "רגיל", linked: "", sourceWoId: o.sourceWoId ?? "", sourceQuoteId: "" } as never));
  if (o.places !== l.perSheet || o.cut !== 1 || o.sourceWoId) must(await api.saveReleaseLine({ woId, qty: Math.ceil(o.qty / o.places), perSheet: o.places, cut: o.cut } as never));
  must(await api.saveRoute({ woId, centers: [...o.centers, "ship"] } as never));
  return woId;
}

test("the wizard and the old open/release path produce identical jobs for the same input", async () => {
  await plant();
  const a = await line("לקוח אשף", "BOX-W1", 10000, 10500);
  const b = await line("לקוח אשף", "BOX-W1", 10000, 10500);
  const oldId = await oldPath(a, { qty: 10000, gross: 10500, places: 8, cut: 2, centers: ["paper", "print", "cut", "die", "glue"] });

  let d: WizardDraft = withLine(emptyDraft(), b);
  d = { ...d, knife: 4, cut: 2, centers: ["paper", "print", "cut", "die", "glue"] };
  assert.deepEqual(stepErrors("review", d), []);
  const res = await runWizard(API, d);
  assert.ok(res.ok, res.ok ? "" : res.error);
  assert.deepEqual(await shape(res.data.woId), await shape(oldId));
  // the numbers the wizard showed are what the server stored
  const q = wizardQty(d);
  const wo = (await shape(res.data.woId)).wo;
  assert.equal(Number(wo.qty), q.releaseQty);
  assert.equal(q.releaseQty, 1250);
  assert.equal(wo.status, "draft");
});

test("the wizard and the old path are identical when copying from an earlier job, and with one place (no release save)", async () => {
  await plant();
  const src = await line("לקוח העתקה", "BOX-W2", 2000, 2000);
  const srcWo = await oldPath(src, { qty: 2000, gross: 2000, places: 1, cut: 1, centers: ["print", "glue"] });
  must(await api.releaseWork([srcWo] as never));
  const a = await line("לקוח העתקה", "BOX-W2", 3000, 3150);
  const b = await line("לקוח העתקה", "BOX-W2", 3000, 3150);
  const oldId = await oldPath(a, { qty: 3000, gross: 3150, places: 1, cut: 1, centers: ["print", "glue"], sourceWoId: srcWo });
  let d = withLine(emptyDraft(), b);
  d = withSource({ ...d, step: "spec" }, { woId: srcWo, jobNo: src.jobNo, route: ["print", "glue", "ship"], perSheet: 1, jobType: "רגיל", combo: false, why: "" });
  assert.deepEqual(d.centers, ["print", "glue"], "the route is suggested from the earlier job");
  const res = await runWizard(API, d);
  assert.ok(res.ok, res.ok ? "" : res.error);
  assert.deepEqual(await shape(res.data.woId), await shape(oldId));

  // without a copy and with the line's own places, the release line is not saved (the release screen untouched)
  const c = await line("לקוח העתקה", "BOX-W3", 500, 500);
  assert.equal(wizardCalls({ ...withLine(emptyDraft(), c), centers: ["print"] }).release, null);
});

test("opening the same line twice updates its draft, as advanceOrder does on the open screen", async () => {
  await plant();
  const l = await line("לקוח סירוב", "BOX-W4", 100, 100);
  const d = { ...withLine(emptyDraft(), l), centers: ["print"] };
  must(await runWizard(API, d) as never);
  // same line again after it moved to release: the draft is updated, not duplicated (advanceOrder rule)
  const again = await runWizard(API, d);
  assert.ok(again.ok);
  const n = (await raw(`select count(*)::int as n from work_orders where order_id = $1`, [l.id]))[0] as { n: number };
  assert.equal(n.n, 1);
});

// ── validations, one per rule ──
const L: WizardLine = { id: "o1", jobNo: "1", orderNo: "PO", customer: "לקוח", itemCode: "X", description: "קופסה", lot: "", qtyOrdered: 1000, qtyForWo: 1000, grossQty: 1050, perSheet: 1, dueDate: DAY, jobType: "רגיל", aux: false, spec: {} };
const ok = (): WizardDraft => ({ ...withLine(emptyDraft(), L), centers: ["print"] });

test("step line: a customer and a line are required, and an auxiliary item is refused", () => {
  assert.deepEqual(stepErrors("line", emptyDraft()), ["wiz.err.customer", "wiz.err.line"]);
  assert.deepEqual(stepErrors("line", { ...emptyDraft(), customer: "לקוח" }), ["wiz.err.line"]);
  assert.deepEqual(stepErrors("line", withLine(emptyDraft(), { ...L, aux: true })), ["wiz.err.aux"]);
  assert.deepEqual(stepErrors("line", ok()), []);
  assert.equal(canReach(emptyDraft(), "spec"), false, "no skipping ahead past an invalid step");
});

test("step spec: copy on needs a chosen job", () => {
  assert.deepEqual(stepErrors("spec", { ...ok(), copy: true, source: null }), ["wiz.err.source"]);
  assert.deepEqual(stepErrors("spec", withSource(ok(), null)), []);
});

test("step qty: whole positive quantity, gross not below it, waste up to 50%, whole knife and cut, a known type", () => {
  assert.deepEqual(stepErrors("qty", { ...ok(), qty: 0, gross: 0 }), ["wiz.err.qty"]);
  assert.deepEqual(stepErrors("qty", { ...ok(), qty: 10.5, gross: 11 }), ["wiz.err.qty"]);
  assert.deepEqual(stepErrors("qty", { ...ok(), gross: 900 }), ["wiz.err.gross"]);
  assert.deepEqual(stepErrors("qty", { ...ok(), gross: 1600 }), ["wiz.err.waste"]);
  assert.deepEqual(stepErrors("qty", { ...ok(), knife: 0 }), ["wiz.err.knife"]);
  assert.deepEqual(stepErrors("qty", { ...ok(), knife: 2.5 }), ["wiz.err.knife"]);
  assert.deepEqual(stepErrors("qty", { ...ok(), cut: 501 }), ["wiz.err.cut"]);
  assert.deepEqual(stepErrors("qty", { ...ok(), jobType: "אחר" }), ["wiz.err.jobType"]);
  assert.deepEqual(stepErrors("qty", ok()), []);
  assert.equal(grossFromWaste(1000, 5), 1050);
  assert.equal(wizardQty({ qty: 1000, gross: 1050, knife: 1, cut: 1 }).wastePct, 5);
});

test("step route: at least one station; places need the die-cut and a sheet cut needs the guillotine", () => {
  assert.deepEqual(stepErrors("route", { ...ok(), centers: [] }), ["wiz.err.route"]);
  assert.deepEqual(stepErrors("route", { ...ok(), centers: ["ship"] }), ["wiz.err.route"]);
  assert.deepEqual(stepErrors("route", { ...ok(), knife: 4 }), ["wiz.err.routeDie"]);
  assert.deepEqual(stepErrors("route", { ...ok(), cut: 2, centers: ["print", "die"] }), ["wiz.err.routeCut"]);
  assert.deepEqual(stepErrors("route", { ...ok(), knife: 4, cut: 2, centers: ["print", "cut", "die"] }), []);
});

test("review gathers every step's errors; firstInvalid points at the earliest", () => {
  const bad = { ...ok(), qty: 0, centers: [] };
  const all = stepErrors("review", bad);
  assert.ok(all.includes("wiz.err.qty") && all.includes("wiz.err.route"), all.join(","));
  assert.equal(firstInvalid(bad), "qty");
  assert.equal(firstInvalid(ok()), null);
});

test("every number in the review names its source", () => {
  const d = { ...ok(), knife: 4, cut: 2, centers: ["print", "cut", "die"] };
  const rows = reviewRows(d, String);
  for (const r of rows) assert.ok(r.source.startsWith("wiz.src."), r.label);
  const by = Object.fromEntries(rows.map((r) => [r.label, r]));
  assert.equal(by["wiz.f.knife"]!.source, "wiz.src.typed");
  assert.equal(by["wiz.f.qty"]!.source, "wiz.src.order");
  assert.equal(by["wiz.f.sheets"]!.value, "125");
  assert.equal(by["wiz.f.sheets"]!.source, "wiz.src.rule");
});

test("the draft survives a reload and a broken saved draft is ignored", () => {
  const d = { ...ok(), step: "route" as const, knife: 3 };
  assert.deepEqual(parseDraft(JSON.stringify(d)), d);
  assert.equal(parseDraft("{not json"), null);
  assert.equal(parseDraft(JSON.stringify({ ...d, v: 2 })), null);
  assert.equal(parseDraft(JSON.stringify({ ...d, step: "nope" })), null);
  assert.equal(parseDraft(null), null);
});
