// חתימה ותעודה חתומה ב־Blob (מפרט 04, חלק ה־POD): נכתבת כהפניה, המסך מקבל כתובת ולא בתים, חתימה אחת על כמה תעודות נשמרת פעם אחת,
// בלי Blob — base64 כמו קודם, ושורות ישנות (base64) עוד נקראות. והעברת הקיים (scripts/pod-to-blob.mjs): מאומתת, חוזרת, לא דורסת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { useBlobStore, type BlobStore } from "@/lib/mes/files/blob.server";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";
// @ts-expect-error JS script
import { backfillPod, readerDeployed } from "../../scripts/pod-to-blob.mjs";
// @ts-expect-error JS script
import { restorePod } from "../../scripts/pod-from-blob.mjs";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { serveFile } from "@/lib/mes/files/serve.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

function memoryStore(opts: { failPut?: boolean } = {}) {
  const objects = new Map<string, { bytes: Buffer; contentType: string }>();
  const store: BlobStore = {
    put: async (pathname, body, contentType) => {
      if (opts.failPut) throw new Error("blob down");
      objects.set(pathname, { bytes: body, contentType });
      return pathname;
    },
    get: async (pathname) => objects.get(pathname) ?? null,
    remove: async (pathname) => void objects.delete(pathname),
  };
  return { store, objects };
}
async function withBlob<T>(store: BlobStore | null, fn: () => Promise<T>): Promise<T> {
  const before = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = store ? "test-token" : "";
  if (store) useBlobStore(store);
  try {
    return await fn();
  } finally {
    useBlobStore(null);
    if (before === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = before;
  }
}

async function plant() {
  const uid = `pd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל חתימות", `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חתימות" }));
  return { plantId: p.plantId, owner: uid };
}
let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function issued() {
  const jobNo = freshJobNo(630000, 20000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח חתימות", itemCode: "ITEM-P", description: "קופסה", qty: 100, price: 9, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty: 100, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 100 }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}
const PNG_BYTES = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("-signature-1234567890")]);
const PNG = PNG_BYTES.toString("base64");
const PDF_BYTES = Buffer.from("%PDF-1.4 signed note");
const HTML = Buffer.from("<html><script>alert(1)</script></html>").toString("base64");
const SVG = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>").toString("base64");
const row = async (id: string) => (await raw(`select pod_data, pod_mime, status from deliveries where id = $1`, [id]))[0] as { pod_data: string; pod_mime: string; status: string };
const driverCall = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);
async function pairedPhone() {
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית חתימות" } as never));
  return ((await (await driverCall("pair", { code: pairCode })).json()) as { token: string }).token;
}
const signBody = (query: string, at: string, signer = "ישראל ישראלי") => ({ query, signer, png: PNG, at, lat: 32.33, lng: 34.85, accuracy: 12, method: "qr" });

test("signed by link with Blob: the row holds a reference under plants/<plant>/pod/<note>/<random>, the object holds the signature, and the screen gets a short URL, not the bytes", async () => {
  const { store, objects } = memoryStore();
  await withBlob(store, async () => {
    const p = await plant();
    const id = await issued();
    const token = must(await api.createSignLink({ id, sentTo: "050-1234567" } as never)).token;
    must(await api.signByLink({ token, signer: "דנה לוי", png: PNG } as never));
    const stored = (await row(id)).pod_data;
    assert.match(stored, new RegExp(`^blob:plants/${p.plantId}/pod/${id}/[0-9a-f-]{36}\\.png$`), "an unguessable name");
    assert.deepEqual([...objects.values()][0]!.bytes, PNG_BYTES);
    assert.equal([...objects.values()][0]!.contentType, "image/png");
    const doc = must(await api.getDelivery(id as never));
    assert.match(doc.podUrl, /^\/api\/files\/plants\//);
    assert.equal(JSON.stringify(doc).includes(PNG), false, "the signature bytes are not in the payload");
  });
});

test("without Blob, with a Blob that throws, or with bytes that are not a real image: base64 in the row as before, nothing lost, nothing orphaned", async () => {
  await withBlob(null, async () => {
    await plant();
    const id = await issued();
    const token = must(await api.createSignLink({ id, sentTo: "050-1234567" } as never)).token;
    must(await api.signByLink({ token, signer: "דנה לוי", png: PNG } as never));
    assert.equal((await row(id)).pod_data, PNG);
    assert.equal(must(await api.getDelivery(id as never)).podUrl, `data:image/png;base64,${PNG}`);
  });
  const down = memoryStore({ failPut: true });
  await withBlob(down.store, async () => {
    await plant();
    const id = await issued();
    must(await api.signByLink({ token: must(await api.createSignLink({ id, sentTo: "050-1234567" } as never)).token, signer: "דנה לוי", png: PNG } as never));
    assert.equal((await row(id)).pod_data, PNG, "the upload threw: the signature is kept as base64");
    const second = await issued();
    must(await api.attachPod({ id: second, name: "חתומה.pdf", mime: "application/pdf", data: PDF_BYTES.toString("base64") } as never));
    assert.equal((await row(second)).pod_data, PDF_BYTES.toString("base64"));
    assert.equal(down.objects.size, 0);
  });
  const ok = memoryStore();
  await withBlob(ok.store, async () => {
    await plant();
    const id = await issued();
    const fake = Buffer.from("not-a-real-png").toString("base64");
    must(await api.signByLink({ token: must(await api.createSignLink({ id, sentTo: "050-1234567" } as never)).token, signer: "דנה לוי", png: fake } as never));
    assert.equal((await row(id)).pod_data, fake, "an unknown content stays base64, never uploaded as a runnable type");
    assert.equal(ok.objects.size, 0);
  });
});

test("a delivery id that is not a plain id never becomes a path: no object, no stray file, the bytes stay base64 (write-side twin of the #96 read guard)", async () => {
  const { storePod } = await import("@/lib/mes/files/pod-store.server");
  const ok = memoryStore();
  await withBlob(ok.store, async () => {
    for (const bad of ["../x", "a/b", "a\\b", "x/../../etc", "%2e%2e/x", "a b", ".", "..", "x\u0000y", "\u05d0\u05d1", "a".repeat(81), ""]) {
      assert.equal(await storePod("plant-1", bad, PNG), PNG, `refused: ${JSON.stringify(bad)}`);
    }
    assert.equal(await storePod("pl/../x", "good-1", PNG), PNG, "an odd plant segment is refused too");
    assert.equal(ok.objects.size, 0, "nothing was uploaded for any crafted id");
    const ref = await storePod("plant-1", "h-copy-1", PNG);
    assert.match(ref, /^blob:plants\/plant-1\/pod\/h-copy-1\/[0-9a-f-]{36}\.png$/, "a normal id (uuid or h-copy-1) still goes to Blob");
    assert.equal(ok.objects.size, 1);
  });
});

test("the office upload: only PNG / JPEG / WEBP / HEIC / PDF by the bytes (a lie about the type, HTML and SVG are refused), a size cap, and the stored type is the real one", async () => {
  const { store, objects } = memoryStore();
  await withBlob(store, async () => {
    await plant();
    const a = await issued();
    for (const [what, data, mime] of [["html", HTML, "image/png"], ["svg", SVG, "image/svg+xml"], ["html as pdf", HTML, "application/pdf"]] as const) {
      const r = await api.attachPod({ id: a, name: "x", mime, data } as never);
      assert.equal(r.ok, false, what);
      assert.match((r as { error: string }).error, /תמונה .*PDF בלבד/, what);
      const r2 = await api.receiveSignedNote({ id: a, name: "x", mime, data } as never);
      assert.equal(r2.ok, false, `${what} (receive)`);
    }
    const big = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(4_600_000, 1)]).toString("base64");
    const tooBig = await api.attachPod({ id: a, name: "x", mime: "application/pdf", data: big } as never);
    assert.equal(tooBig.ok, false);
    assert.equal(objects.size, 0, "nothing was uploaded for a refused file");
    // PDF שהוצהר כתמונה: נשמר כמו שהוא באמת
    must(await api.attachPod({ id: a, name: "חתומה", mime: "image/png", data: PDF_BYTES.toString("base64") } as never));
    assert.equal((await row(a)).pod_mime, "application/pdf");
    assert.equal([...objects.values()][0]!.contentType, "application/pdf");
    assert.deepEqual([...objects.values()][0]!.bytes, PDF_BYTES);
    assert.match(must(await api.getDelivery(a as never)).podUrl, /^\/api\/files\//);
  });
});

test("a failed write removes what it uploaded: a file for a note that was not issued, a link used twice, a batch with one closed note; one object per note, never shared", async () => {
  const { store, objects } = memoryStore();
  await withBlob(store, async () => {
    await plant();
    // תעודה שכבר נחתמה: קליטה נוספת נכשלת, והאובייקט שהועלה בשבילה נמחק (נשאר רק של הראשונה)
    const a = await issued();
    must(await api.attachPod({ id: a, name: "ראשון", mime: "application/pdf", data: PDF_BYTES.toString("base64") } as never));
    const first = objects.size;
    const second = await api.receiveSignedNote({ id: a, name: "שני", mime: "application/pdf", data: Buffer.concat([PDF_BYTES, Buffer.from(" other")]).toString("base64") } as never);
    assert.equal(second.ok, false, "a note that already has its signed file is not closed again");
    assert.equal(objects.size, first, "the object uploaded for the refused call is gone");
    // קישור שנשרף: חתימה שנייה נדחית ואין אובייקט יתום
    const b = await issued();
    const token = must(await api.createSignLink({ id: b, sentTo: "050-1234567" } as never)).token;
    must(await api.signByLink({ token, signer: "דנה", png: PNG } as never));
    const sizeAfterFirst = objects.size;
    const again = await api.signByLink({ token, signer: "דנה", png: PNG } as never);
    assert.equal(again.ok, false);
    assert.equal(objects.size, sizeAfterFirst, "a refused signature leaves nothing in the Blob");
    // חתימה אחת על שתי תעודות: אובייקט לכל תעודה, לא משותף; ותעודה אחת נסגרה בינתיים: כלום לא נכתב ולא נשאר
    const c = await issued();
    const d = await issued();
    const e = await issued();
    must(await api.attachPod({ id: e, name: "x", mime: "application/pdf", data: PDF_BYTES.toString("base64") } as never));
    must(await api.signNotesTogether({ ids: [c, d], signer: "אבי", png: PNG } as never));
    const refC = (await row(c)).pod_data;
    const refD = (await row(d)).pod_data;
    assert.notEqual(refC, refD, "one object per note");
    objects.delete(refC.slice(5));
    assert.ok(objects.has(refD.slice(5)), "deleting one note's object does not touch the other's evidence");
    const before = objects.size;
    const f = await issued();
    must(await api.receiveSignedNote({ id: f, name: "y", mime: "application/pdf", data: PDF_BYTES.toString("base64") } as never));
    const bad = await api.signNotesTogether({ ids: [await issued(), f], signer: "אבי", png: PNG } as never);
    assert.equal(bad.ok, false);
    assert.equal(objects.size, before + 1, "only the signed file of f; the batch left no object");
  });
});

test("the supplier's writes: a finger signature goes to Blob, a signed file only if its bytes are an image or a PDF, and the supplier may read exactly its own note's file", async () => {
  const { store, objects } = memoryStore();
  await withBlob(store, async () => {
    const p = await plant();
    const partnerId = `part-${crypto.randomUUID().slice(0, 8)}`;
    const other = `part-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into partners (id, plant_id, name, role) values ($1, $3, 'ספק א', 'supplier'), ($2, $3, 'ספק ב', 'supplier')`, [partnerId, other, p.plantId]);
    const mk = async (pid: string) => {
      const sup = `ps-${crypto.randomUUID().slice(0, 8)}`;
      await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'ספק', $2, true)`, [sup, `${sup}@x.test`]);
      await raw(`insert into members (user_id, plant_id, role, display_name, partner_id) values ($1, $2, 'operator', 'ספק', $3)`, [sup, p.plantId, pid]);
      return sup;
    };
    const supA = await mk(partnerId);
    const supB = await mk(other);
    const noteA = await issued();
    const noteA2 = await issued();
    const noteA3 = await issued();
    await raw(`update deliveries set partner_id = $1 where id = any($2::text[])`, [partnerId, [noteA, noteA2, noteA3]]);
    asUser(supA);
    must(await api.supplierSign({ id: noteA, signer: "מנהל משמרת", png: PNG } as never));
    const sig = (await row(noteA)).pod_data;
    assert.match(sig, new RegExp(`^blob:plants/${p.plantId}/pod/${noteA}/`));
    for (const [data, mime] of [[HTML, "image/png"], [SVG, "image/svg+xml"]] as const) {
      const r = await api.supplierSignFile({ id: noteA2, name: "x", mime, data } as never);
      assert.equal(r.ok, false);
    }
    assert.equal(objects.size, 1, "a refused file uploaded nothing");
    must(await api.supplierSignFile({ id: noteA2, name: "חתום.pdf", mime: "application/pdf", data: PDF_BYTES.toString("base64") } as never));
    const file = (await row(noteA2)).pod_data;
    assert.match(file, /^blob:/);
    assert.equal(objects.get(file.slice(5))!.contentType, "application/pdf");
    must(await api.supplierSignPaper({ id: noteA3, signer: "אבי" } as never));
    assert.equal((await row(noteA3)).pod_data, "", "a paper sign-off stores no file");
    // קריאה דרך הנתיב: הספק של התעודה כן, ספק אחר לא, ואנונימי 401
    const get = (path: string, userId: string | null) => serveFile(path, { userId: async () => { if (!userId) throw new Error("no session"); return userId; } });
    assert.equal((await get(sig.slice(5), supA)).status, 200);
    assert.equal((await get(sig.slice(5), supB)).status, 404, "another supplier of the same plant");
    assert.equal((await get(sig.slice(5), null)).status, 401);
    assert.equal((await get(file.slice(5), p.owner)).status, 200, "the plant's manager");
    asUser(p.owner);
  });
});

test("the driver app: the signature goes to Blob before the transaction, a repeat or a refused signature leaves no extra object, and a Blob that throws keeps base64", async () => {
  const { store, objects } = memoryStore();
  await withBlob(store, async () => {
    const p = await plant();
    const token = await pairedPhone();
    const id = await issued();
    const code = must(await api.getDelivery(id as never)).signCode;
    const at = new Date().toISOString();
    const first = (await (await driverCall("sign", signBody(code, at), token)).json()) as any;
    assert.equal(first.ok, true);
    const ref = (await row(id)).pod_data;
    assert.match(ref, new RegExp(`^blob:plants/${p.plantId}/pod/${id}/`));
    assert.equal(objects.size, 1);
    const repeat = (await (await driverCall("sign", signBody(code, at), token)).json()) as any;
    assert.equal(repeat.again, true);
    assert.equal(objects.size, 1, "an idempotent repeat leaves no extra object");
    const other = (await (await driverCall("sign", signBody(code, new Date().toISOString(), "מישהו אחר"), token)).json()) as any;
    assert.equal(other.ok, false);
    assert.equal(objects.size, 1, "a refused signature leaves no object");
    assert.equal((await row(id)).pod_data, ref, "the first signature stands");
  });
  const down = memoryStore({ failPut: true });
  await withBlob(down.store, async () => {
    await plant();
    const token = await pairedPhone();
    const id = await issued();
    const code = must(await api.getDelivery(id as never)).signCode;
    assert.equal((((await (await driverCall("sign", signBody(code, new Date().toISOString()), token)).json()) as any).ok), true);
    assert.equal((await row(id)).pod_data, PNG, "the upload threw: base64 as before");
  });
});

test("backfill: random unguessable keys, only real files move, the moved rows are logged, a dry run counts only, a failed or changed row is never touched; the reverse restores from the log; the script refuses to move until the site reports it can read references", async () => {
  const { store, objects } = memoryStore();
  await withBlob(null, async () => {
    await plant();
    const ids = [await issued(), await issued(), await issued(), await issued()];
    const datas = [PNG_BYTES, Buffer.concat([PNG_BYTES, Buffer.from("-2")]), Buffer.concat([PNG_BYTES, Buffer.from("-3")]), Buffer.from("<html>")];
    for (const [i, id] of ids.entries()) await raw(`update deliveries set pod_data = $1, pod_mime = 'image/png', pod_name = 'x' where id = $2`, [datas[i]!.toString("base64"), id]);
    const query = async (text: string, params?: unknown[]) => ({ rows: (await raw(text, params as never)) as any[] });
    const sizes = new Map<string, number>();
    const fake = {
      put: async (path: string, bytes: Buffer, mime: string) => {
        if (bytes.equals(datas[1]!)) return; // העלאה שנראית הצליחה אבל לא נשמרה: האימות חייב לתפוס
        objects.set(path, { bytes, contentType: mime });
        sizes.set(path, bytes.length);
      },
      size: async (path: string) => sizes.get(path) ?? null,
    };
    const dry = await backfillPod({ query, store: fake });
    assert.equal(dry.moved, 0);
    assert.equal((await row(ids[0]!)).pod_data.startsWith("blob:"), false, "a dry run touches nothing");

    const moved: { id: string; plant: string; ref: string; mime: string; bytes: number }[] = [];
    const run = await backfillPod({ query, store: fake, apply: true, onMoved: (m: any) => moved.push(m) });
    assert.ok(run.failed.some((f: { id: string }) => f.id === ids[1]), "the unverified upload is reported");
    assert.ok(run.unsupported.includes(ids[3]), "an HTML file is never moved");
    assert.equal((await row(ids[3]!)).pod_data, datas[3]!.toString("base64"));
    assert.equal((await row(ids[1]!)).pod_data, datas[1]!.toString("base64"), "the failed row is untouched");
    const ref0 = (await row(ids[0]!)).pod_data;
    assert.match(ref0, /^blob:plants\/.+\/pod\/.+\/[0-9a-f-]{36}\.png$/, "a random key, not derived from the ids");
    assert.deepEqual(objects.get(ref0.slice(5))!.bytes, datas[0]);
    // (בבסיס יש גם שורות base64 של בדיקות אחרות: מסתכלים רק על שלנו)
    const ours = new Set([ids[0], ids[2]]);
    const mine = moved.filter((m) => ours.has(m.id));
    assert.deepEqual(mine.map((m) => m.id).sort(), [ids[0], ids[2]].sort(), "the moved rows are logged");

    // חזרה: מהלוג מחזירים base64 רק לשורה שעדיין מחזיקה בדיוק את ההפניה
    await raw(`update deliveries set pod_data = 'changed' where id = $1`, [ids[2]]);
    const back = await restorePod({ rows: mine, query, read: async (ref: string) => objects.get(ref.slice(5))?.bytes ?? null, apply: true });
    assert.deepEqual([back.restored, back.skipped, back.failed.length], [1, 1, 0]);
    assert.equal((await row(ids[0]!)).pod_data, datas[0]!.toString("base64"));
    assert.equal((await row(ids[2]!)).pod_data, "changed", "a row that changed meanwhile is not overwritten");
    const dryBack = await restorePod({ rows: mine, query, read: async () => Buffer.from("x"), apply: false });
    assert.equal(dryBack.restored, 0);
  });
  // המעבר מסרב כשהאתר הפרוס עוד לא יודע לקרוא הפניות
  assert.deepEqual(await readerDeployed(async () => ({ ok: true }), "https://x.example"), { ok: false, why: "the deployed site does not report the pod-ref capability yet" });
  assert.equal((await readerDeployed(async () => ({ caps: ["pod-ref"] }), "https://x.example")).ok, true);
  assert.equal((await readerDeployed(async () => { throw new Error("offline"); }, "https://x.example")).ok, false);
  assert.equal((await readerDeployed(async () => ({ caps: ["pod-ref"] }), "")).ok, false, "no SITE_URL: no move");
  const { handleHealth } = await import("@/lib/mes/health.server");
  assert.deepEqual(((await (await handleHealth()).json()) as { caps: string[] }).caps, ["pod-ref"]);
});

test("client-reachable api files load the POD adapter inside their handlers (a top-level .server import breaks the production build, as in #80), and nothing else reads pod_data", async () => {
  const { readFileSync } = await import("node:fs");
  for (const f of ["src/lib/mes/api/delivery.ts", "src/lib/mes/api/sign-link.ts", "src/lib/mes/api/supplier-notes.ts", "src/lib/mes/api/wa-sign.ts"]) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /^import[^\n]*pod-store\.server/m, `${f} imports the adapter at the top`);
    assert.match(readFileSync(f, "utf8"), /await import\("@\/lib\/mes\/files\/pod-store\.server"\)/, `${f} loads it dynamically`);
  }
  // the one signature on several notes (/ship-sign): its core moved to the server-only sign-many.server.ts (the one app, 2.12), which the
  // client-reachable api/sign-many.ts loads inside its handler — so neither the adapter nor the core reaches the browser
  assert.doesNotMatch(readFileSync("src/lib/mes/api/sign-many.ts", "utf8"), /^import[^\n]*(pod-store|sign-many)\.server/m, "api/sign-many.ts imports a .server file at the top");
  assert.match(readFileSync("src/lib/mes/api/sign-many.ts", "utf8"), /await import\("@\/lib\/mes\/sign-many\.server"\)/, "api/sign-many.ts loads its core inside the handler");
  assert.match(readFileSync("src/lib/mes/sign-many.server.ts", "utf8"), /pod-store\.server/, "the core stores the signature through the adapter");
  // הקריאה היחידה של pod_data היא readDelivery (דרך podUrl): אין עוד מקום שמפענח אותו כ־base64
  const hits = (await import("node:child_process")).execFileSync("grep", ["-rln", "pod_data", "src"], { encoding: "utf8" }).split("\n").filter(Boolean).sort();
  assert.ok(hits.every((f) => /api\/delivery\.ts|pod-store\.server|logix-partial\.server|api\/trucks\.ts|api\/sign-link|api\/sign-many|sign-many\.server|api\/supplier-notes|driver-app\.server|wa-sign\.server/.test(f)), hits.join(", "));
  // ושום מקום לא מעלה בלי לבדוק את התוכן: ההעלאה היחידה היא storePod, שבודקת magic bytes
  assert.match(readFileSync("src/lib/mes/files/pod-store.server.ts", "utf8"), /sniffBase64/);
});
