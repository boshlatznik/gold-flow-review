// הבעלים 15.12 (1003689 BOX1326 "גליונות - הדפסת צבע אחד", דו צדדי): "4 יח' במבלט בלי שטאנץ בתהליך — אי אפשר לשחרר" עם "הצג תהליך" בלבד.
// הבעלים: "לשאול אם להפוך ליחידה אחת". בלי שטאנץ הגיליון הוא היחידה: אותה כמות לייצור, גיליונות × 1, גם בצד השני של הפקע הדו צדדית.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { releaseIssues } from "@/lib/mes/rules/release-issues";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function setup(jobNo: string, jobType = "דו צדדי") {
  const uid = `ou-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: `מפעל ${jobNo}` })) as { plantId: string };
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "32841", customer: "ביג - בג שיווק", itemCode: "BOX1326", description: "גליונות - הדפסת צבע אחד", qty: 7400, price: 1, dueDate: israelYmd() } as never));
  const { id: sideA } = must(await api.advanceOrder({ orderId, qty: 7400, gross: 7400, jobType } as never)) as { id: string };
  const side = (await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, `${jobNo}D`]))[0] as { id: string } | undefined;
  return { plantId, sideA, sideB: side?.id ?? "" };
}
const state = async (woId: string) =>
  (await raw(`select w.qty, w.qty_in_sheets, o.per_sheet from work_orders w join orders o on o.id = w.order_id where w.id = $1`, [woId]))[0] as { qty: number; qty_in_sheets: boolean; per_sheet: number };

test("release row: units per sheet without a die offers one unit per sheet (not for a combination, a cut, or an unsaved row)", () => {
  const row = { hasRoute: true, centers: ["print", "mount"], sheetUps: 0, parts: [], qtyOrdered: 7400 };
  const noDie = releaseIssues(row, { qty: "1850", perSheet: "4", cut: "1" }, false).find((i) => i.kind === "sheetsNoDie");
  assert.equal(noDie?.offer, "oneUnit", "1003689: 4 per sheet, no die → ask to make it one unit");
  assert.equal(releaseIssues(row, { qty: "1850", perSheet: "4", cut: "1" }, true).find((i) => i.kind === "sheetsNoDie")?.offer, undefined, "unsaved: save first");
  assert.equal(releaseIssues({ ...row, centers: ["print", "cut"] }, { qty: "925", perSheet: "8", cut: "2" }, false).find((i) => i.kind === "sheetsNoDie")?.offer, undefined, "with a sheet cut");
  const combo = { ...row, sheetUps: 2, parts: [{ label: "a", ordered: 100, ups: 1 }, { label: "b", ordered: 100, ups: 1 }] };
  assert.equal(releaseIssues(combo, { qty: "100", perSheet: "2", cut: "1" }, false).find((i) => i.kind === "sheetsNoDie")?.offer, undefined, "a combination needs a die");
});

test("1003689: one unit per sheet on side A changes side B too, keeps the units to produce, logs it, and the job releases", async () => {
  const s = await setup("1003689");
  assert.ok(s.sideB, "side B opened with D");
  must(await api.saveRoute({ woId: s.sideA, centers: ["print", "mount", "pack"] } as never));
  must(await api.saveRoute({ woId: s.sideB, centers: ["print", "mount"] } as never));
  must(await api.saveReleaseLine({ woId: s.sideA, qty: 1850, perSheet: 4, cut: 1 } as never));
  must(await api.saveReleaseLine({ woId: s.sideB, qty: 1850, perSheet: 4, cut: 1 } as never));
  const blocked = (await api.releaseWork([s.sideA] as never)) as R<number>;
  assert.equal(blocked.ok, false, "4 per sheet without a die can't release");

  const res = must(await api.releaseOneUnit({ woId: s.sideA } as never)) as { woNos: string[]; units: number };
  assert.deepEqual(res.woNos.sort(), ["1003689", "1003689D"]);
  assert.equal(res.units, 7400);
  for (const id of [s.sideA, s.sideB]) {
    const st = await state(id);
    assert.deepEqual([Number(st.qty), st.qty_in_sheets, Number(st.per_sheet)], [7400, false, 1], "7,400 sheets × 1 — same 7,400 units");
  }
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'fix'`, [s.sideB])) as { summary: string }[];
  assert.ok(moves.some((m) => m.summary.includes("יחידה אחת בגיליון")), JSON.stringify(moves));
  const rows = must(await api.listRelease()) as { id: string; perSheet: number; qty: number }[];
  assert.deepEqual(rows.filter((r) => r.id === s.sideA).map((r) => [r.qty, r.perSheet]), [[7400, 1]]);
  must(await api.releaseWork([s.sideA] as never));
  assert.equal(((await raw(`select status from work_orders where id = $1`, [s.sideB]))[0] as { status: string }).status, "released");
});

test("one unit is refused with a die in the route, and a regular job changes alone", async () => {
  const s = await setup("1003690", "רגיל");
  must(await api.saveRoute({ woId: s.sideA, centers: ["print", "die", "pack"] } as never));
  must(await api.saveReleaseLine({ woId: s.sideA, qty: 1850, perSheet: 4, cut: 1 } as never));
  const refused = (await api.releaseOneUnit({ woId: s.sideA } as never)) as R<unknown>;
  assert.equal(refused.ok, false);
  assert.match(refused.ok ? "" : refused.error, /יש שטאנץ בתהליך/);
  assert.equal(Number((await state(s.sideA)).per_sheet), 4, "nothing changed");

  must(await api.saveRoute({ woId: s.sideA, centers: ["print", "pack"] } as never));
  const res = must(await api.releaseOneUnit({ woId: s.sideA } as never)) as { woNos: string[] };
  assert.deepEqual(res.woNos, ["1003690"]);
  assert.equal(Number((await state(s.sideA)).qty), 7400);
});
