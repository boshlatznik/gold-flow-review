// קריאה אמיתית ב־AI למפעל ניסיון (משתמש, 20.10.2026: "תשתמש במפתח של VERCEL"). עולה כסף — רצה רק ביד, ולא ברשימת test:db:
//   KEEP_XAI=1 node --import ./_test/db/register.mjs --test _test/db/trial-real-ai.test.ts
// המסלול לפי מה שיש בסביבה (ai/client.ts aiRoute): Gateway של Vercel (AI_GATEWAY_API_KEY / VERCEL_OIDC_TOKEN), אחרת xAI ישירות.
// המסמכים סינתטיים (בלי נתוני לקוח): הזמנה באנגלית וצילום של קופסה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { aiRoute } from "@/lib/mes/ai/client";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const route = aiRoute();
const skip = !process.env.KEEP_XAI || !route ? "real AI only by hand: KEEP_XAI=1 and an AI key (Vercel Gateway or xAI)" : false;

async function image(lines: { text: string; size: number; bold?: boolean }[], box = false): Promise<string> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const canvas = createCanvas(1240, 900);
  const g = canvas.getContext("2d");
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, 1240, 900);
  if (box) {
    g.fillStyle = "#c2410c";
    g.fillRect(320, 120, 600, 620);
    g.fillStyle = "#fde68a";
    g.fillRect(360, 160, 520, 200);
  }
  g.fillStyle = box ? "#1f2937" : "#000000";
  let y = box ? 240 : 80;
  for (const line of lines) {
    g.font = `${line.bold ? "bold " : ""}${line.size}px sans-serif`;
    g.fillText(line.text, box ? 390 : 60, y);
    y += line.size + 22;
  }
  return canvas.toBuffer("image/png").toString("base64");
}

async function read(data: string, name: string, kind: "pack" | "order") {
  const res = (await api.readOrderStream({ name, mime: "image/png", data, kind })) as unknown as Response;
  return (await res.text())
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { type: string; fileId?: string; used?: number; pulled?: { customer: string; orderNo: string; lines: { itemCode: string; description: string; qty: string }[] } | null; message?: string });
}

test(`real AI (${route || "no key"}): a trial buyer's order photo is read into job tickets; a pack photo opens the example`, { skip, timeout: 300_000 }, async () => {
  asUser("");
  const email = `real-ai-${crypto.randomUUID().slice(0, 8)}@outside.test`;
  const started = must(await api.startTrial({ name: "Real AI Buyer", email, password: "buyer-pass-1", plantName: "Real AI Plant", country: "Cyprus", demoAck: true, lang: "en" }));
  const userId = ((await raw(`select user_id from trial_plants where plant_id = $1`, [started.plantId]))[0] as { user_id: string }).user_id;
  // 8 הקריאות נפתחות אחרי אישור המייל (trial-launch.test.ts בודק את הקישור עצמו)
  await raw(`update trial_plants set email_verified_at = now(), verify_hash = '' where plant_id = $1`, [started.plantId]);
  asUser(userId);

  const order = await image([
    { text: "ACME FOODS LTD", size: 44, bold: true },
    { text: "PURCHASE ORDER No. PO-4711", size: 34, bold: true },
    { text: "Date: 20/10/2026          Supplier: Real AI Plant", size: 26 },
    { text: "Item      Description                         Quantity      Delivery", size: 26, bold: true },
    { text: "AF-12     Cereal box 200g, 4 colours          12,000        01/12/2026", size: 26 },
    { text: "AF-13     Cereal box 500g, 4 colours           6,000        01/12/2026", size: 26 },
    { text: "Please confirm. Thank you.", size: 24 },
  ]);
  const started1 = Date.now();
  const events = await read(order, "po-4711.png", "order");
  const ms = Date.now() - started1;
  assert.equal(events[0]!.type, "trial");
  assert.equal(events[0]!.used, 1);
  const done = events.find((e) => e.type === "done");
  console.log(`order photo: ${route}, ${ms} ms, end: ${events.at(-1)!.type}${events.at(-1)!.message ? ` (${events.at(-1)!.message})` : ""}`);
  assert.ok(done?.pulled, `the reader finished with a result: ${JSON.stringify(events.map((e) => [e.type, e.message]))}`);
  console.log(`  read: customer "${done.pulled.customer}", order "${done.pulled.orderNo}", lines ${done.pulled.lines.map((l) => `${l.itemCode}/${l.qty}`).join(", ")}`);
  assert.match(done.pulled.orderNo, /4711/);
  assert.ok(done.pulled.lines.some((l) => String(l.qty).replace(/\D/g, "") === "12000"), "the 12,000 line");
  const file = (await raw(`select ok, summary from trial_files where id = $1`, [events[0]!.fileId]))[0] as { ok: boolean; summary: string };
  assert.equal(file.ok, true);
  const summary = JSON.parse(file.summary) as { lines: { itemCode: string; description: string; qty: number }[] };
  const confirmed = must(
    await api.confirmTrialOrder({
      fileId: events[0]!.fileId,
      customer: done.pulled.customer,
      orderNo: done.pulled.orderNo,
      lines: summary.lines.filter((l) => l.qty > 0).map((l) => ({ itemCode: l.itemCode, description: l.description, qty: l.qty, due: "2026-12-01" })),
      fileName: "po-4711.png",
      fileMime: "image/png",
      fileData: order,
    }),
  );
  console.log(`  confirmed: order ${confirmed.orderCode}, job tickets ${confirmed.jobNos.join(", ")}`);
  assert.ok(confirmed.jobNos.length >= 1);

  const pack = await image(
    [
      { text: "CHOCO", size: 64, bold: true },
      { text: "CRUNCH", size: 64, bold: true },
      { text: "120 g", size: 40 },
    ],
    true,
  );
  const started2 = Date.now();
  const packEvents = await read(pack, "pack.png", "pack");
  console.log(`pack photo: ${Date.now() - started2} ms, end: ${packEvents.at(-1)!.type}${packEvents.at(-1)!.message ? ` (${packEvents.at(-1)!.message})` : ""}`);
  assert.equal(packEvents[0]!.used, 2, "the pack photo is a reading too");
  assert.ok(["done", "error", "idle"].includes(packEvents.at(-1)!.type), "the reading ends — the screen opens the example either way");
  const state = must(await api.trialState());
  assert.deepEqual(state.readings, { used: 2, limit: 8 });
});
