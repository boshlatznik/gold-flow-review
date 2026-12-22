/**
 * Writes the golden files of the plant-profile snapshot test. Run ONCE on main's documents, before they read the plant's profile:
 *   node --import ./_test/db/register.mjs _test/db/plant-profile.golden.ts
 * The test (plant-profile.test.ts) renders the same inputs with the reference plant's profile and must match these bytes.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { GOLDEN_DIR } from "./plant-profile-fixtures.ts";
import { renderDocs, viteLoader } from "./plant-profile-render.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(r.error);
  return r.data;
};

/** One issued note, dates and ids frozen so the bytes never depend on the day */
async function makeDoc() {
  const uid = `ppg-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל לדוגמה" } as never));
  const plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as { plant_id: string }).plant_id;
  const qty = 4500;
  const { id: orderId } = must(await api.createOrder({ jobNo: "190500", orderNo: "PO-7788", customer: "לקוח לדוגמה", itemCode: "BOX-1", description: "קופסה 20x10x5", qty, price: 2.45, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const doc = must(await api.getDelivery(id as never));
  let text = JSON.stringify(doc);
  // every timestamp and date → one fixed moment; every uuid → a fixed one; the plant's id too
  text = text.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g, "2026-12-01T08:30:00.000Z");
  text = text.replace(/"\d{4}-\d{2}-\d{2}"/g, '"2026-12-01"');
  text = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "00000000-0000-4000-8000-000000000001");
  text = text.split(plantId).join("plant-fixture");
  return JSON.parse(text) as Record<string, unknown>;
}

mkdirSync(GOLDEN_DIR, { recursive: true });
if (!existsSync(`${GOLDEN_DIR}/delivery-doc.json`)) writeFileSync(`${GOLDEN_DIR}/delivery-doc.json`, JSON.stringify(await makeDoc(), null, 2) + "\n");
const load = await viteLoader();
try {
  const out = await renderDocs(load);
  for (const [name, html] of Object.entries(out)) writeFileSync(`${GOLDEN_DIR}/${name}.html`, html + "\n");
  console.log(`wrote ${Object.keys(out).length} golden files to ${GOLDEN_DIR}`);
} finally {
  await load.close();
}
process.exit(0);
