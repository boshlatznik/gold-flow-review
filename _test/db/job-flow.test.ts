// מסלול הפקע (בעלים 29.10.2026): ה־QR בשלט ובתווית המיכל פותח את הדרך שהמשטח / המיכל עבר — תחנות, מכונות, עובדים, זמנים.
import assert from "node:assert/strict";
import { test } from "node:test";
import QRCode from "qrcode";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { jobFlow } from "@/lib/mes/api/flow";
import { flowFromScan, flowSteps, flowUrl, spanText } from "@/lib/mes/rules/flow";
import { jobFromScan } from "@/lib/mes/rules/scan-code";
import { parsePalletCode } from "@/lib/mes/rules/ship-scan";
import { QR_LEVEL } from "@/lib/mes/box-qr";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("the QR is the flow address — short (a few large modules), and a scan at the station / at shipping still finds the pallet or the job", () => {
  const sign = flowUrl("https://gold-mes.vercel.app/", { code: "245365/1" });
  assert.equal(sign, "https://gold-mes.vercel.app/f?c=245365/1");
  const box = flowUrl("https://gold-mes.vercel.app", { code: "245365/1", box: "B-245365-0003" });
  assert.equal(box, "https://gold-mes.vercel.app/f?b=B-245365-0003&c=245365/1");
  for (const text of [sign, box]) {
    const qr = QRCode.create(text, { errorCorrectionLevel: QR_LEVEL });
    assert.ok(qr.version <= 4, `version ${qr.version}`);
    // שלט: 26 מ״מ; מיכל: 36 — מודול של יותר מ־0.5 מ״מ
    assert.ok(26 / (qr.modules.size + 8) >= 0.5, `${(26 / (qr.modules.size + 8)).toFixed(2)} mm`);
  }
  assert.deepEqual(flowFromScan(box), { code: "245365/1", box: "B-245365-0003" });
  assert.deepEqual(jobFromScan(sign), { code: "245365/1" }, "station: straight into the pallet job");
  assert.deepEqual(jobFromScan(box), { code: "245365/1" }, "station: a container label enters its job");
  assert.deepEqual(parsePalletCode(sign), { woNo: "245365/1" }, "shipping scan: the pallet");
  assert.equal(flowFromScan("https://gold-mes.vercel.app/station/abc"), null);
  assert.equal(flowFromScan("245365/1"), null);
});

test("durations: minutes, hours:minutes, days; nothing when a side is missing", () => {
  assert.equal(spanText("2026-10-29T08:00:00Z", "2026-10-29T08:40:00Z"), "40 דק׳");
  assert.equal(spanText("2026-10-29T08:00:00Z", "2026-10-29T09:25:00Z"), "1:25 ש׳");
  assert.equal(spanText("2026-10-27T08:00:00Z", "2026-10-29T08:00:00Z"), "2 ימים");
  assert.equal(spanText("", "2026-10-29T08:00:00Z"), "");
});

test("a pallet's path stops where it left the mother job: later stations and later runs are not its own", () => {
  const steps = [
    { id: "s1", seq: 1, centerId: "print", status: "done" },
    { id: "s2", seq: 2, centerId: "die", status: "active" },
    { id: "s3", seq: 3, centerId: "glue", status: "pending" },
  ];
  const run = (stepId: string, startedAt: string, finishedAt: string, operator: string) => ({ stepId, machine: "M", operator, startedAt, setupDoneAt: "", finishedAt, good: 10, scrap: 0, phase: finishedAt ? "done" : "run" });
  const runs = [run("s1", "2026-10-29T06:00:00Z", "2026-10-29T07:00:00Z", "דנה"), run("s2", "2026-10-29T08:00:00Z", "", "יוסי"), run("s2", "2026-10-29T12:00:00Z", "", "רון")];
  const name = (id: string) => id.toUpperCase();
  const cut = flowSteps("1000", steps, runs, "2026-10-29T10:00:00Z", name);
  assert.deepEqual(cut.map((s) => [s.center, s.status, s.runs.map((r) => r.operator).join()]), [["PRINT", "done", "דנה"], ["DIE", "done", "יוסי"]]);
  assert.equal(cut[1]!.runs[0]!.finishedAt, "2026-10-29T10:00:00Z", "an open run ends when the pallet left");
  const all = flowSteps("1000", steps, runs, "", name);
  assert.deepEqual(all.map((s) => s.status), ["done", "active", "pending"]);
});

test("flow of a pallet: the mother's stations up to the split, the pallet that left (who, from where, to where), then its own stations — with machines and workers", async () => {
  const uid = `fl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "דנה כהן", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מסלול" }));
  const { createPallet } = await import("@/lib/mes/pallet-api");
  const jobNo = String(670000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "דין שיווק", itemCode: "BOX1632", description: "מארז 150/150/40", qty: 2000, gross: 2000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 2000, gross: 2000 }));
  must(await api.saveRoute({ woId, centers: ["print", "glue"] }));
  must(await api.releaseWork([woId]));
  must(await api.startSetup({ woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(woId));
  must(await createPallet({ woId, qty: 800, print: false }));

  const flow = must(await jobFlow({ code: `${jobNo}/1` }));
  assert.equal(flow.kind, "pallet");
  assert.equal(flow.palletNo, "1");
  assert.equal(flow.customer, "דין שיווק");
  const shape = flow.nodes.map((n) => (n.type === "step" ? `${n.step.centerId}:${n.step.status}` : `pallet ${n.hop.palletNo}`));
  assert.deepEqual(shape, ["print:done", "pallet 1", "glue:active", "ship:pending"]);
  const print = flow.nodes[0]!;
  assert.ok(print.type === "step" && print.step.runs[0]!.operator === "דנה כהן" && print.step.runs[0]!.machine && print.step.runs[0]!.setupDoneAt, JSON.stringify(print));
  const hop = flow.nodes[1]!;
  assert.ok(hop.type === "hop" && hop.hop.qty === 800 && hop.hop.by === "דנה כהן" && hop.hop.to === "הדבקה", JSON.stringify(hop));
  // הכתיב הישן של המשטח מוצא אותו גם הוא
  assert.equal(must(await jobFlow({ code: `${jobNo}/מ1` })).woNo, `${jobNo}/1`);
  // הפקע עצמה: כל הדרך, ומה שלפניה מקווקו
  assert.deepEqual(must(await jobFlow({ code: jobNo })).nodes.map((n) => (n.type === "step" ? n.step.status : "hop")), ["active", "pending", "pending"]);
  assert.match((await jobFlow({ code: "999999999" }) as { ok: false; error: string }).error, /לא נמצאה/);
});
