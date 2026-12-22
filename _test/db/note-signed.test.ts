// התעודה החתומה נושאת את החתימה בכל מקום שהיא מופיעה (הבעלים 2.12): "שם:" = מי שקיבל, "תאריך:" = רגע החתימה, ובתיבת "חתימת המקבל" התמונה.
// מצייר אחד (DeliverySheet) למסך, להדפסה ול־PDF של המייל. לא נחתמה / "ביטול קבלה" — התיבות ריקות כמו היום. תצוגה בלבד: התעודה לא משתנה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { fmtDateTime, israelYmd } from "@/lib/mes/rules/dates";
import { signedReceipt } from "@/lib/mes/rules/note-signed";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const PNG = "iVBORw0KGgo=";
let plantId = "";
let seq = 0;

// הרכיבים עצמם (tsx) נטענים דרך vite, כמו בבדיקות הדפדפן: אותו קוד שמצייר את המסך, את ההדפסה ואת ה־PDF
type Sheet = (props: { doc: api.DeliveryDoc; mark: "מקור" | "העתק" | "טיוטה" }) => unknown;
let server: { ssrLoadModule: (p: string) => Promise<Record<string, unknown>>; close: () => Promise<void> } | null = null;
let DeliverySheet: Sheet;
before(async () => {
  const { createServer } = (await import("vite")) as unknown as { createServer: (o: unknown) => Promise<NonNullable<typeof server>> };
  server = await createServer({
    root: process.cwd(),
    configFile: false,
    logLevel: "warn",
    resolve: { alias: { "@": path.resolve("src") } },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  DeliverySheet = (await server.ssrLoadModule("/src/components/packing-list.tsx")).DeliverySheet as Sheet;
});
after(async () => {
  await server?.close();
});
const render = (doc: api.DeliveryDoc) => renderToStaticMarkup(createElement(DeliverySheet as never, { doc, mark: "העתק" }));

async function plant() {
  const uid = `ns-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים חתימה", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל תעודה חתומה" }));
  plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as { plant_id: string }).plant_id;
}
async function issued(customer: string, qty = 100) {
  const no = String(760000 + Math.floor(Math.random() * 30000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: `IT-${no}`, description: "קופסה", qty, price: 9, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}
/** חתימה של הלקוח בוואטסאפ (wa-sign), כמו בטלפון: POD עם שם, רגע ותמונה */
async function signByWhatsApp(customer: string, id: string, signer: string) {
  must(await api.waSignSettingsSave({ enabled: true, dryRun: true, linkHours: 72, batchMinutes: 10, quietFrom: "20:00", quietTo: "07:00", perSignerDay: 3 } as never));
  const has = await raw(`select id from customers where plant_id = $1 and name = $2`, [plantId, customer]);
  if (!has.length) await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [crypto.randomUUID(), plantId, customer]);
  must(await api.waSignCustomerSave({ customer, on: true, when: "issue", signers: [{ id: "", role: "", name: "דנה", phone: "050-000-0001" }] } as never));
  const contact = must(await api.waSignCustomer({ customer } as never)).signers[0]!;
  must(await api.waSignSend({ ids: [id], contacts: {}, resend: false } as never));
  const body = ((await raw(`select j.body from wa_sign_links l join meal_wa_jobs j on j.id = l.wa_job_id where l.contact_id = $1 order by l.created_at desc limit 1`, [contact.id]))[0] as { body: string }).body;
  const token = body.match(/\/w\/([A-Za-z0-9_-]{43})/)![1]!;
  must(await api.waSignSubmit({ token, signer, png: PNG, notes: [{ id, lines: [], note: "" }] } as never));
}
/** מה שבתוך "שם:", "תאריך:" ותיבת "חתימת המקבל" בדף המצויר */
function footer(html: string) {
  const name = html.match(/data-signed="name"[^>]*>([^<]*)</)?.[1] ?? null;
  const at = html.match(/data-signed="at"[^>]*>(?:<bdi[^>]*>)?([^<]*)</)?.[1] ?? null;
  const image = html.match(/<img[^>]*data-signed="image"[^>]*>/)?.[0] ?? null;
  return { name, at, image };
}

test("a note signed by WhatsApp: the name, the moment and the signature image sit inside the note's own boxes; unsigned and after 'ביטול קבלה' they are empty again", async () => {
  await plant();
  const id = await issued("לקוח חתום");

  // לא נחתמה: כמו היום, שלוש התיבות ריקות
  const before = must(await api.getDelivery(id as never));
  assert.equal(signedReceipt(before), null);
  const empty = footer(render(before));
  assert.equal(empty.name, "", "שם: empty");
  assert.equal(empty.at, "", "תאריך: empty");
  assert.equal(empty.image, null, "no image in the signature box");

  await signByWhatsApp("לקוח חתום", id, "רונית לוי");
  const signed = must(await api.getDelivery(id as never));
  assert.equal(signed.status, "shipped");
  const receipt = signedReceipt(signed)!;
  assert.ok(receipt, "a signed note has a receipt");
  assert.equal(receipt.name, "רונית לוי");
  assert.equal(receipt.at, fmtDateTime(signed.podPhone!.at), "the signing moment, as the screen shows it (dd.mm.yyyy hh:mm, Israel)");
  assert.match(receipt.at, /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}$/);
  assert.equal(receipt.image, signed.podUrl);
  const html = render(signed);
  const box = footer(html);
  assert.equal(box.name, "רונית לוי", "שם: the receiver");
  assert.equal(box.at, receipt.at, "תאריך: the signing date and time");
  assert.ok(box.image, "the signature image is inside the box");
  assert.ok(box.image!.includes(`src="${signed.podUrl.replace(/&/g, "&amp;")}"`), "the stored signature itself");
  assert.match(box.image!, /object-contain/, "scaled to fit, keeping its aspect ratio");
  assert.match(box.image!, /max-h-full/);
  assert.match(box.image!, /max-w-full/);
  // התיבה עצמה לא גדלה ולא נותנת לתמונה לצאת ממנה
  const holder = html.match(/<div class="([^"]*)"[^>]*><img[^>]*data-signed="image"/)?.[1] ?? "";
  assert.match(holder, /h-\[13mm\]/, "the box keeps its 13 mm height");
  assert.match(holder, /overflow-hidden/, "nothing leaves the box");

  // ה־Packing List באנגלית: אותה חתימה מעל הקו, השם והרגע מתחת
  const en = render({ ...signed, lang: "en" } as api.DeliveryDoc);
  const enBox = footer(en);
  assert.ok(enBox.image, "Signature of Recipient carries the image");
  assert.match(en, /רונית לוי/);
  assert.ok(en.includes(receipt.at));

  // ביטול קבלה: חזרה ל"הונפקה" והתיבות שוב ריקות
  must(await api.undoSignature({ id, reason: "בדיקה" } as never));
  const undone = must(await api.getDelivery(id as never));
  assert.equal(undone.status, "issued");
  assert.equal(signedReceipt(undone), null);
  const back = footer(render(undone));
  assert.deepEqual([back.name, back.at, back.image], ["", "", null], "after 'ביטול קבלה' the boxes are empty");
  assert.equal(footer(render({ ...undone, lang: "en" } as api.DeliveryDoc)).image, null);

  // תצוגה בלבד: הציור לא כתב כלום לתעודה
  const row = (await raw(`select status, pod_signer, pod_data from deliveries where id = $1`, [id]))[0] as { status: string; pod_signer: string; pod_data: string };
  assert.deepEqual([row.status, row.pod_signer, row.pod_data], ["issued", "", ""]);
});

test("no drawn signature, no image: 'marked delivered' or a paper photo leave the boxes empty; a non-image POD never lands in the box", () => {
  const base = { status: "shipped", podUrl: "/api/files/x.png", podMime: "image/png" };
  const pod = { signer: "דנה", at: "2026-12-01T11:15:00Z", lat: null, lng: null, accuracy: null, typed: false, byLink: true, whatsapp: "", warehouse: "" };
  assert.deepEqual(signedReceipt({ ...base, podPhone: pod } as never), { name: "דנה", at: "01/12/2026 13:15", image: "/api/files/x.png" });
  assert.equal(signedReceipt({ ...base, podPhone: null } as never), null, "marked delivered / paper photo: no podPhone");
  assert.equal(signedReceipt({ ...base, podPhone: pod, podMime: "application/pdf" } as never), null, "a scanned PDF is not a signature image");
  assert.equal(signedReceipt({ ...base, podPhone: pod, podUrl: "" } as never), null);
  assert.equal(signedReceipt({ ...base, podPhone: { ...pod, signer: " " } } as never), null);
  assert.equal(signedReceipt({ ...base, podPhone: pod, status: "issued" } as never), null);
  assert.equal(signedReceipt({ ...base, podPhone: pod, status: "cancelled" } as never), null);
});

test("print and email use this same signed sheet: the office print, the print window, the screen and both mail paths draw DeliverySheet from getDelivery", () => {
  const src = (p: string) => readFileSync(p, "utf8");
  // הדפסה למדפסת המשרד: הדף מצויר מחוץ למסך מ־DeliverySheet, ומצולם (page-raster מטמיע כל תמונה, גם את החתימה, לפני הצילום)
  assert.match(src("src/components/note-print.tsx"), /<DeliverySheet doc=\{doc\} mark=\{mark\} \/>/);
  assert.match(src("src/routes/_app/ship.print.tsx"), /getDelivery\(\{ data: id \}\)[\s\S]*<DeliverySheet doc=\{doc\}/);
  assert.match(src("src/routes/_app/ship.$id.tsx"), /<DeliverySheet doc=\{doc\}/);
  // מייל: ה־PDF הוא צילום של אותו DeliverySheet, מהתעודה כפי ש־getDelivery מחזיר אותה (חתומה — עם החתימה)
  for (const file of ["src/components/note-mail.tsx", "src/components/notes-mail.tsx"]) {
    const s = src(file);
    assert.match(s, /getDelivery\(\{ data: id \}\)/, file);
    assert.match(s, /<DeliverySheet doc=\{res\.data\} mark="העתק" \/>[\s\S]*sheetsToJpeg[\s\S]*jpegsToPdf/, file);
  }
  const raster = src("src/lib/mes/page-raster.ts");
  assert.match(raster, /sheetsToJpeg[\s\S]*await inlineImages\(node\)/, "the mail PDF waits for the signature image before the capture");
  assert.match(raster, /sheetsToPng[\s\S]*inlineImages/, "so does the print");
  // ובשני הדפים התיבות נגזרות מאותו כלל
  assert.match(src("src/components/delivery-docs.tsx"), /signedReceipt\(doc\)/);
  assert.match(src("src/components/packing-list.tsx"), /signedReceipt\(doc\)/);
});
