// קליטת הזמנה בזרימה: המסך מתמלא תוך כדי, עצירה באמצע משאירה את מה שזוהה, וזמן נחתך רק כשאין התקדמות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import { partialJson } from "@/lib/mes/rules/partial-json";

/** תמונה "אמיתית" בעיני הבדיקה: סימני התחלה וסוף של JPEG (תמונה בלי סימנים לא נשלחת ל־AI — image-mime) */
const FAKE_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("x".repeat(192)), Buffer.from([0xff, 0xd9])]);

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const REPLY = JSON.stringify({
  customer: "לקוח י",
  taxId: "519000145",
  orderNo: "1855",
  reference: "WT-2103956",
  openedOn: "04/10/2026",
  subtotal: "5200.00",
  vat: "936.00",
  total: "6136.00",
  lines: [
    { itemCode: "", productName: "קרטונים / מארזים", details: "שם עבודה: מקט PK-DLLGBOX\nפרטי הדפסה:\nהדפסה: צד אחד | צבעוני | 4 צבעים CMYK\nריצת שטנץ - מבלט קיים\nמבלט 158148", qty: "500", unitPrice: "6.8", lineTotal: "3400.00" },
    { itemCode: "", productName: "קרטונים / מארזים", details: "שם עבודה: מקט PK-DLSMBO\nריצת שטנץ\nמבלט 159018", qty: "1000", unitPrice: "1.2", lineTotal: "1200.00" },
    { itemCode: "", productName: "קרטונים / מארזים", details: "שם עבודה: מקט PK-DLLABOX\nריצת שטנץ\nמבלט חדש 183640", qty: "500", unitPrice: "1.2", lineTotal: "600.00" },
  ],
  text: "",
});

/** תשובת xAI בזרימה (SSE). stopAt: עד איפה לשלוח לפני שהזרם "נתקע" (ממתין עד ביטול) */
function fakeXai(opts: { chunk?: number; stopAt?: number; gapMs?: number } = {}): typeof fetch {
  return (async (_url: unknown, init?: RequestInit) => {
    const signal = init?.signal;
    const body = opts.stopAt ? REPLY.slice(0, opts.stopAt) : REPLY;
    const size = opts.chunk ?? 40;
    const enc = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        const fail = () => controller.error(new DOMException("aborted", "AbortError"));
        signal?.addEventListener("abort", fail);
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "..." } }] })}\n\n`));
        for (let i = 0; i < body.length; i += size) {
          if (signal?.aborted) return;
          controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: body.slice(i, i + size) } }] })}\n\n`));
          await new Promise((r) => setTimeout(r, opts.gapMs ?? 2));
        }
        if (opts.stopAt) return; // נתקע: לא סוגר — מחכה לעצירה או לחוסר התקדמות
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  }) as typeof fetch;
}

test("partial JSON: only complete values, never half a string", () => {
  assert.deepEqual(partialJson('{"customer":"דפוס בא'), {});
  assert.deepEqual(partialJson('{"customer":"לקוח י","taxId":"5500'), { customer: "לקוח י" });
  assert.deepEqual(partialJson('{"a":"1","lines":[{"itemCode":"X","qty":"5"},{"itemCode":"Y'), { a: "1", lines: [{ itemCode: "X", qty: "5" }, {}] });
  assert.deepEqual(partialJson('{"a":"x\\"y","b":1}'), { a: 'x"y', b: 1 });
  assert.equal(partialJson("no json"), null);
});

async function setup(xai: typeof fetch) {
  const uid = `os-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל קליטה בזרימה" }));
  process.env.XAI_API_KEY = "test-key";
  // xAI מדומה; רשם החברות לא זמין בבדיקה
  globalThis.fetch = (async (url: unknown, init?: RequestInit) =>
    String(url).includes("x.ai") ? xai(url as string, init) : new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200 })) as typeof fetch;
  const photo = { name: "scan.jpg", mime: "image/jpeg", data: FAKE_JPEG.toString("base64") };
  return { p, photo };
}

async function readEvents(res: Response, until?: (e: ReadEvent) => boolean): Promise<ReadEvent[]> {
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const events: ReadEvent[] = [];
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = lines.pop() ?? "";
    for (const l of lines) {
      if (!l.trim()) continue;
      const e = JSON.parse(l) as ReadEvent;
      events.push(e);
      if (until?.(e)) {
        await reader.cancel(); // כמו "עצור" בדפדפן
        return events;
      }
    }
  }
  return events;
}

test("photo stopped in the middle: customer and the job already recognised arrive before the end and stay", async () => {
  const cut = REPLY.indexOf('{"itemCode":"","productName":"קרטונים / מארזים","details":"שם עבודה: מקט PK-DLSMBO');
  const { photo } = await setup(fakeXai({ stopAt: cut }));
  const res = (await api.readOrderStream(photo)) as unknown as Response;
  const events = await readEvents(res, (e) => e.type === "partial" && e.pulled.lines.length >= 1 && Boolean(e.pulled.lines[0]!.qty));
  const last = events.filter((e) => e.type === "partial").at(-1) as Extract<ReadEvent, { type: "partial" }>;
  assert.ok(!events.some((e) => e.type === "done"), "fields arrive while the read is still going");
  assert.equal(last.pulled.customer, "לקוח י");
  assert.equal(last.pulled.taxId, "519000145");
  assert.equal(last.pulled.orderNo, "1855");
  assert.equal(last.pulled.lines[0]!.itemCode, "PK-DLLGBOX");
  assert.equal(last.pulled.lines[0]!.qty, "500");
  assert.match(last.stage, /לקוח/);
  // השדות המוקדמים מגיעים לפני השורה: הלקוח הופיע באירוע קודם
  const firstCustomer = events.findIndex((e) => e.type === "partial" && e.pulled.customer);
  const firstLine = events.findIndex((e) => e.type === "partial" && e.pulled.lines.length > 0);
  assert.ok(firstCustomer >= 0 && firstCustomer < firstLine);
});

test("no progress ends as idle with what was found; slow but progressing is not cut; full read gives three jobs", async () => {
  const { p } = await setup(fakeXai());
  const file = { bytes: FAKE_JPEG, mime: "image/jpeg", name: "scan.jpg" };
  const run = async (fetcher: typeof fetch, idleMs: number) => {
    const events: ReadEvent[] = [];
    await readOrderEvents(p.plantId, file, (e) => events.push(e), new AbortController().signal, { fetcher, idleMs });
    return events;
  };
  const idle = (await run(fakeXai({ stopAt: REPLY.indexOf('"lines"') }), 300)).at(-1)!;
  assert.equal(idle.type, "idle");
  assert.equal((idle as any).pulled.orderNo, "1855");
  const full = (await run(fakeXai({ chunk: 200, gapMs: 120 }), 250)).at(-1)! as Extract<ReadEvent, { type: "done" }>;
  assert.equal(full.type, "done");
  assert.deepEqual(full.pulled.lines.map((l) => l.itemCode), ["PK-DLLGBOX", "PK-DLSMBO", "PK-DLLABOX"]);
  assert.equal(full.pulled.reference, "WT-2103956");
});
