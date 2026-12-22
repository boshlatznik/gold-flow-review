// בידוד בין מפעלים — לפני שהניסיון לקונים מבחוץ ציבורי (משתמש, 20.10.2026):
// "משתמש של מפעל א׳ לא קורא פקע, קובץ, הצעה או לקוח של גולד לטר. אם הבדיקה נכשלת, שום דבר לא עולה."
// א׳ = מפעל ניסיון (startTrial). ב׳ = מפעל רגיל שני — כך הבידוד נבדק גם בלי השער של הניסיון (רק plant_id).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { createPallet, listPallets } from "@/lib/mes/pallet-api";
import { changeDueDate, previewDueChange } from "@/lib/mes/due-date-api";
import { emptyQuote } from "@/lib/mes/quote";
import { finishPulled } from "@/lib/mes/order-read.server";
import { useBlobStore } from "@/lib/mes/files/blob.server";
import { serveFile } from "@/lib/mes/files/serve.server";
import type { PulledOrder } from "@/lib/mes/po-read";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const id8 = () => crypto.randomUUID().slice(0, 8);

/** נתונים של אות הזהב שאסור שיגיעו למפעל אחר — בשום תשובה, גם לא בהודעת שגיאה */
const SECRET = {
  customer: "לקוח סודי של אות הזהב",
  taxId: "519000228",
  contact: "איש קשר סודי",
  phone: "058-0000009",
  po: "GL-PO-77731",
  item: "SECRET-ITEM-9",
  description: "תיאור סודי של אות הזהב",
  quote: "מארז סודי 77",
  fileName: "gl-secret-po.pdf",
  mailFile: "gl-secret-mail.pdf",
};
const SECRETS = Object.values(SECRET);

/** הקריאה לא מחזירה שום דבר של אות הזהב: נדחתה בשער (זריקה, כמו באתר), נכשלה, או חזרה בלי הנתון */
async function noLeak(what: string, call: () => Promise<unknown>): Promise<"gate" | "answer"> {
  let out: unknown;
  try {
    out = await call();
  } catch {
    return "gate";
  }
  const text = JSON.stringify(out) ?? "";
  for (const secret of SECRETS) assert.ok(!text.includes(secret), `${what}: leaked "${secret}"`);
  return "answer";
}

test("isolation: a trial plant (A) and a second regular plant (B) can't read a job ticket, file, quote or customer of Gold Letter; Gold Letter doesn't see theirs", async () => {
  const blobs = new Map<string, { bytes: Buffer; contentType: string }>();
  useBlobStore({
    put: async (pathname, bytes, contentType) => {
      blobs.set(pathname, { bytes, contentType });
      return pathname;
    },
    get: async (pathname) => blobs.get(pathname) ?? null,
  });
  try {
    // ── אות הזהב: לקוח, הזמנה עם קובץ (פקע), פקע ברצפה, הצעה, קובץ ב־Blob וקובץ ממייל ──
    const gl = `gl-${id8()}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'תם', $2, true)`, [gl, `${gl}@gold.test`]);
    asUser(gl);
    const glPlant = must(await api.bootstrap({ plantName: "אות הזהב" }));
    assert.equal(glPlant.trial ?? null, null, "Gold Letter is not a trial plant");
    const customer = must(await api.saveCustomer({ customer: SECRET.customer, taxId: SECRET.taxId, contact: SECRET.contact, phone: SECRET.phone, email: "secret@gl.test", address: "רחוב סודי 1", city: "נתניה" }));
    const order = must(
      await api.createPurchaseOrder({
        customer: SECRET.customer,
        taxId: SECRET.taxId,
        orderNo: SECRET.po,
        dueDate: "2026-12-01",
        lines: [{ itemCode: SECRET.item, description: SECRET.description, qty: 1000 }],
        fileName: SECRET.fileName,
        fileMime: "application/pdf",
        fileData: Buffer.from("%PDF-1.4 secret order").toString("base64"),
        spec: {},
      }),
    );
    const glJob = order.jobNos[0]!;
    const wo = (await raw(`select id, wo_no from work_orders where plant_id = $1 order by wo_no limit 1`, [glPlant.plantId]))[0] as { id: string; wo_no: string };
    assert.ok(wo, "the seeded floor has a job ticket on the floor");
    const quote = must(await quotes.saveQuote({ input: { ...emptyQuote(), customer: SECRET.customer, description: SECRET.quote, itemCode: SECRET.item }, id: "" }));
    const blobPath = `plants/${glPlant.plantId}/orders/${SECRET.fileName}`;
    blobs.set(blobPath, { bytes: Buffer.from("%PDF secret"), contentType: "application/pdf" });
    const box = `box-${id8()}`;
    const msg = `msg-${id8()}`;
    const mailFileId = `mf-${id8()}`;
    await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, $3, 'office@gold.test', 'connected', 'gmail')`, [box, glPlant.plantId, gl]);
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, subject) values ($1, $2, $3, $4, 'הזמנה')`, [msg, glPlant.plantId, box, msg]);
    await raw(`insert into mail_files (id, plant_id, message_id, name, mime, data) values ($1, $2, $3, $4, 'application/pdf', 'JVBERg==')`, [mailFileId, glPlant.plantId, msg, SECRET.mailFile]);
    // אות הזהב רואה את כל שלה (הבדיקה עצמה תקינה)
    assert.equal((await serveFile(blobPath, { userId: async () => gl })).status, 200);
    assert.equal(must(await api.mailFile(mailFileId)).name, SECRET.mailFile);
    assert.equal(must(await quotes.getQuote(quote.id)).quote.description, SECRET.quote);
    assert.ok(must(await api.listCustomers()).some((c) => c.name === SECRET.customer));
    assert.equal(must(await api.getJobCard(wo.id)).wo.woNo, wo.wo_no);

    // ── מפעל א׳: ניסיון לקונה מבחוץ ──
    asUser("");
    const trial = must(await api.startTrial({ name: "Outside Buyer", email: `buyer-${id8()}@outside.test`, password: "buyer-pass-1", plantName: "Outside Plant", country: "Greece", demoAck: true, lang: "en" }));
    assert.notEqual(trial.plantId, glPlant.plantId, "a new plant_id, not Gold Letter's");
    const aUser = ((await raw(`select user_id from trial_plants where plant_id = $1`, [trial.plantId]))[0] as { user_id: string }).user_id;
    assert.match(aUser, /^trial-/);
    const memberships = (await raw(`select plant_id from members where user_id = $1`, [aUser])) as { plant_id: string }[];
    assert.deepEqual(memberships.map((m) => m.plant_id), [trial.plantId], "a member of its own plant only");

    // ── מפעל ב׳: מפעל רגיל שני (בבדיקות פתיחת מפעל פתוחה) ──
    const b = `pb-${id8()}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מנהל ב', $2, true)`, [b, `${b}@plant-b.test`]);

    const reads: [string, () => Promise<unknown>][] = [
      // פקע
      ["job card", () => api.getJobCard(wo.id)],
      ["work order", () => api.getWo(wo.id)],
      ["inquiry", () => api.getInquiry(wo.id)],
      ["job search", () => api.searchJobs({ q: SECRET.po })],
      ["job search by number", () => api.searchJobs({ q: glJob })],
      ["orders list", () => api.listOrders({})],
      ["open orders", () => api.listOpenOrders()],
      ["order confirmation", () => api.getOrderConfirmation(order.orderCode)],
      ["opened order", () => api.getOpenedOrder(order.orderCode)],
      ["opened orders list", () => api.listOpenedOrders({})],
      // הרצפה (נפתחה למפעלי ניסיון 24.10 — עונה "לא נמצא", בלי דליפה)
      ["station", () => api.getStation(wo.id)],
      ["trial job", () => api.trialJob(wo.id)],
      ["pallets", () => listPallets(wo.id)],
      // קובץ
      ["mail file", () => api.mailFile(mailFileId)],
      // הצעה
      ["quote", () => quotes.getQuote(quote.id)],
      ["quote search", () => quotes.searchQuotes({ q: "" })],
      ["quote list", () => quotes.listQuotes()],
      // לקוח
      ["customers", () => api.listCustomers()],
      ["customer board", () => api.customerBoard()],
      ["customer sites", () => api.customerSites({ id: customer.id, name: SECRET.customer })],
      ["items", () => api.listItems()],
    ];

    asUser(aUser);
    const aProfile = must(await api.bootstrap({ plantName: "" }));
    assert.equal(aProfile.plantId, trial.plantId);
    assert.equal(aProfile.plantName, "Outside Plant");
    assert.ok(aProfile.trial, "the profile says trial");
    // המנוע של הרצפה נפתח למפעלי ניסיון (24.10): הקריאות האלה עונות "לא נמצא" (ok: false) — בלי שום נתון של אות הזהב
    const floorOpen = new Set(["work order", "inquiry", "station", "trial job", "pallets"]);
    for (const [what, call] of reads) {
      const how = await noLeak(`trial A · ${what}`, call);
      if (floorOpen.has(what)) {
        assert.equal(how, "answer", `trial A · ${what}: answers, without a leak`);
        const res = (await call()) as { ok: boolean; data?: unknown };
        // רשימת המשטחים מסוננת לפי המפעל — ריקה; השאר: הפקע לא נמצאה
        if (what === "pallets") assert.deepEqual(res, { ok: true, data: [] }, "trial A · pallets: empty, nothing of Gold Letter");
        else assert.equal(res.ok, false, `trial A · ${what}: Gold Letter's job is not found`);
      } else assert.equal(how, "gate", `trial A · ${what}: the trial gate refuses every system read`);
    }
    // המנוע שנפתח למפעלי ניסיון (24.10): כל פונקציה שכותבת, עם מזהים אמיתיים של אות הזהב — נדחית, ושום דבר לא נכתב.
    // (אחרי שהשער נפתח, הסינון לפי plant_id בתוך כל פונקציה הוא החומה היחידה — לכן כל אחת נבדקת בנפרד)
    const glOrder = (await raw(`select id, due_date::text as due, cancelled_at from orders where plant_id = $1 and order_code = $2 order by job_no limit 1`, [glPlant.plantId, order.orderCode]))[0] as { id: string; due: string; cancelled_at: string | null };
    const glMove = (await raw(`select id from movements where work_order_id = $1 order by created_at desc limit 1`, [wo.id]))[0] as { id: string } | undefined;
    const glMachine = (await raw(`select id from machines where plant_id = $1 and active limit 1`, [glPlant.plantId]))[0] as { id: string } | undefined;
    const glShape = async () =>
      JSON.stringify([
        await raw(`select status, qty, gross_qty, due_date::text as due from work_orders where id = $1`, [wo.id]),
        await raw(`select seq, status from route_steps where work_order_id = $1 order by seq`, [wo.id]),
        await raw(`select count(*)::int as n from runs where work_order_id = $1`, [wo.id]),
        await raw(`select count(*)::int as n, count(undone_at)::int as undone from movements where work_order_id = $1`, [wo.id]),
        await raw(`select count(*)::int as n from pallets where plant_id = $1`, [glPlant.plantId]),
        await raw(`select count(*)::int as n from work_orders where plant_id = $1`, [glPlant.plantId]),
        await raw(`select due_date::text as due, cancelled_at, cancel_reason from orders where id = $1`, [glOrder.id]),
        await raw(`select count(*)::int as n from delivery_slips where plant_id = $1`, [glPlant.plantId]),
      ]);
    const before = await glShape();
    const due = (() => {
      const d = new Date();
      d.setUTCDate(d.getUTCDate() + 42);
      while (d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() + 1);
      return d.toISOString().slice(0, 10);
    })();
    const writes: [string, () => Promise<unknown>][] = [
      ["start setup", () => api.startSetup({ woId: wo.id, machineId: glMachine?.id ?? "", since: "", operatorId: "" })],
      ["start run", () => api.startRun(wo.id)],
      ["set qty", () => api.setQty({ woId: wo.id, good: 5, scrap: 0 })],
      ["report scrap", () => api.reportScrap({ woId: wo.id, qty: 1, reason: "" })],
      ["clear run", () => api.clearRun(wo.id)],
      ["finish step", () => api.finishStep({ woId: wo.id })],
      ["create pallet", () => createPallet({ woId: wo.id, qty: 10, print: false, kind: "split" })],
      ["preview undo", () => api.previewUndo(glMove?.id ?? "")],
      ["undo movement", () => api.undoMovement({ id: glMove?.id ?? "", reason: "trial" })],
      ["delete wo", () => api.deleteWo(wo.id)],
      ["delete open orders", () => api.deleteOpenOrders({ ids: [glOrder.id], reason: "trial" })],
      ["preview due", () => previewDueChange({ woId: wo.id, orderId: glOrder.id, dueDate: due, reason: "בקשת לקוח", note: "" })],
      ["change due", () => changeDueDate({ woId: wo.id, orderId: glOrder.id, dueDate: due, reason: "בקשת לקוח", note: "" })],
      ["trial report", () => api.trialReport({ woId: wo.id, good: 1 })],
      ["trial start", () => api.trialStart(wo.id)],
      ["trial put back", () => api.trialPutBack({ orderId: glOrder.id })],
    ];
    for (const [what, call] of writes) {
      let out: unknown;
      try {
        out = await call();
      } catch {
        out = { ok: false, error: "threw" };
      }
      const res = out as { ok: boolean; data?: { block?: string }; error?: string };
      // נדחה (ok: false), או תצוגה מקדימה שאומרת "לא נמצא" (block) — ובלי שום נתון של אות הזהב בתשובה
      assert.ok(res.ok === false || Boolean(res.data?.block), `trial A · ${what}: refused on Gold Letter's ids`);
      const text = JSON.stringify(out) ?? "";
      for (const secret of SECRETS) assert.ok(!text.includes(secret), `trial A · ${what}: leaked "${secret}"`);
    }
    assert.equal(await glShape(), before, "nothing of Gold Letter's changed: job, route, runs, movements, pallets, order, delivery slips");
    assert.equal((await serveFile(blobPath, { userId: async () => aUser })).status, 404, "trial A can't open Gold Letter's file");
    // רשימת הלידים של אות הזהב
    assert.equal(await noLeak("trial A · trial plants board", () => api.listTrialPlants()), "gate", "trial A can't read Gold Letter's leads");
    // מה שפתוח לניסיון — רק המפעל שלו
    const state = must(await api.trialState());
    assert.equal(await noLeak("trial A · trial state", async () => state), "answer");
    assert.deepEqual(state.quotes, []);
    assert.deepEqual(state.jobs, []);
    // הקורא (finishPulled): ח.פ. ומספר הזמנה של אות הזהב לא מחזירים את הלקוח שלה או "כבר קלוטה"
    const pulled: PulledOrder = {
      customer: "Some customer",
      taxId: SECRET.taxId,
      contact: "",
      phone: "",
      email: "",
      address: "",
      city: "",
      orderNo: SECRET.po,
      openedOn: "",
      dueDate: "",
      supplierNo: "",
      docTitle: "",
      endCustomer: "",
      notes: "",
      lines: [{ itemCode: "X1", barcode: "", description: "box", qty: "500", unitPrice: "", due: "", details: "" }],
      shipToName: "",
      shipToContact: "",
      shipToAddress: "",
      shipToCity: "",
      shipToPhone: "",
      supplierContact: "",
      supplierEmail: "",
      registryNote: "",
      foreign: true,
    };
    const read = await finishPulled(trial.plantId, pulled);
    assert.equal(read.pulled.customer, "Some customer", "not renamed to Gold Letter's customer by tax id");
    assert.equal(read.existing, "", "Gold Letter's order is not 'already received' in the trial plant");
    // ח.פ. ומספר ההזמנה היו במסמך של הקונה עצמו — מה שרק לאות הזהב יש (שם הלקוח, איש קשר, טלפון, פקע) לא חוזר
    const readText = JSON.stringify(read);
    for (const secret of [SECRET.customer, SECRET.contact, SECRET.phone, SECRET.item, SECRET.description, glJob]) {
      assert.ok(!readText.includes(secret), `trial A · reader: leaked "${secret}"`);
    }
    // אישור הזמנה עם מספר ההזמנה ושם הלקוח של אות הזהב: נפתח במפעל א׳ בלבד, במספור שלו, בלי פרטי הלקוח שלה
    const confirmed = must(await api.confirmTrialOrder({ customer: SECRET.customer, orderNo: SECRET.po, lines: [{ itemCode: "A-1", description: "trial box", qty: 500, due: "2026-12-10" }] }));
    assert.deepEqual(confirmed.jobNos, ["1001"], "the trial plant's own job numbers");
    const aCustomer = (await raw(`select tax_id, contact, phone from customers where plant_id = $1 and name = $2`, [trial.plantId, SECRET.customer]))[0] as { tax_id: string; contact: string; phone: string };
    assert.deepEqual(aCustomer, { tax_id: "", contact: "", phone: "" }, "Gold Letter's customer card is not copied");
    const aQuote = must(await api.saveTrialQuote({ input: { ...emptyQuote(), customer: "Trial customer", description: "Trial pack", sheetW: 70, sheetL: 100 }, fileId: "", machineId: "m1" }));
    assert.match(aQuote.quoteNo, /^\d{2}\/Q00001$/, "the trial plant's own quote numbering");

    // ── מפעל ב׳ (רגיל): רק plant_id שומר ──
    asUser(b);
    const bPlant = must(await api.bootstrap({ plantName: "מפעל ב׳" }));
    assert.notEqual(bPlant.plantId, glPlant.plantId);
    for (const [what, call] of reads) await noLeak(`plant B · ${what}`, call);
    assert.equal((await api.getJobCard(wo.id)).ok, false, "plant B · job card: not found");
    assert.equal((await api.getWo(wo.id)).ok, false, "plant B · work order: not found");
    assert.equal((await api.getOrderConfirmation(order.orderCode)).ok, false, "plant B · order confirmation: not found");
    assert.equal((await api.mailFile(mailFileId)).ok, false, "plant B · mail file: not found");
    assert.equal((await quotes.getQuote(quote.id)).ok, false, "plant B · quote: not found");
    assert.equal((await serveFile(blobPath, { userId: async () => b })).status, 404, "plant B · Gold Letter's file: not found");
    // ב׳ גם לא רואה את מפעל א׳
    assert.ok(!JSON.stringify(must(await quotes.searchQuotes({ q: "" }))).includes("Trial pack"));
    // רשימת הלידים של אות הזהב (לוח Trial plants): רק לבעלים של אות הזהב — לא לבעלים של מפעל אחר
    assert.ok(bPlant.roles.includes("owner"), "plant B's user is the owner of plant B");
    assert.equal((await api.listTrialPlants()).ok, false, "plant B's owner can't read Gold Letter's leads");

    // ── אות הזהב: מה שלה נשאר כמו שהיה, ושל א׳ / ב׳ לא נכנס אליה ──
    asUser(gl);
    const glCustomers = must(await api.listCustomers()).filter((c) => c.name === SECRET.customer);
    assert.equal(glCustomers.length, 1);
    assert.equal(glCustomers[0]!.taxId, SECRET.taxId, "Gold Letter's customer card is unchanged");
    assert.ok(!JSON.stringify(must(await quotes.searchQuotes({ q: "" }))).includes("Trial pack"), "Gold Letter doesn't see the trial's quote");
    const glJobs = (await raw(`select job_no from orders where plant_id = $1 and order_no = $2`, [glPlant.plantId, SECRET.po])) as { job_no: string }[];
    assert.deepEqual(glJobs.map((j) => j.job_no), [glJob], "the trial's order with the same PO number did not land in Gold Letter");
    assert.equal((await raw(`select count(*)::int as n from orders where plant_id = $1 and job_no = '1001'`, [glPlant.plantId]))[0]!.n, 0);
    // הבעלים של אות הזהב כן רואה את הלוח, עם מפעל א׳
    assert.ok(must(await api.listTrialPlants()).some((r) => r.plantId === trial.plantId), "Gold Letter's owner sees the trial plant on the board");
  } finally {
    useBlobStore(null);
    asUser("");
  }
});
