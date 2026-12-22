// הזמנת רכש לספק: רמת דחיפות (בעלים 22.11.2026: "במסמך ההזמנה צריך להכניס את רמת הדחיפות, ולבקש מהספק לאשר תאריך לפי הדחיפות").
// שתי רמות בלבד: רגיל (ברירת מחדל) ודחוף. הרמה מודפסת ב־PDF ובמייל עם בקשה לאשר תאריך אספקה, נרשמת ביומן ההזמנה ומופיעה ברשימה;
// בקובץ לחשבשבת היא רק מקדימה את שדה "פרטים" (שורה 13) ב"דחוף" — הזמנה רגילה יוצאת בדיוק כמו קודם. תאריך האספקה נשאר חובה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { fakeGmailOut } from "./gmail-out.ts";
import type { OutMail } from "@/lib/mes/mail/send.server";
import { fileDetails, mailSubject, orderMailText, parseUrgency, poNumberText, urgencyLine, URGENCY_HE } from "@/modules/purchasing/rules/order";
import { poPdf } from "@/modules/purchasing/server/po-pdf.server";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);

test("the rules: two levels only, regular by default, an unknown value is refused; the request to confirm a date is in the text; the file's details start with 'דחוף' only when urgent — a regular order is exactly what it was", () => {
  assert.deepEqual(URGENCY_HE, { regular: "רגיל", urgent: "דחוף" });
  assert.equal(parseUrgency(undefined), "regular");
  assert.equal(parseUrgency(null), "regular");
  assert.equal(parseUrgency(""), "regular");
  assert.equal(parseUrgency("regular"), "regular");
  assert.equal(parseUrgency("urgent"), "urgent");
  for (const bad of ["asap", "URGENT", "דחוף", "very_urgent", 1, true]) assert.throws(() => parseUrgency(bad), /רמת דחיפות לא מוכרת/, String(bad));

  assert.equal(urgencyLine("urgent"), "דחיפות: דחוף — נא לאשר תאריך אספקה לפי הדחיפות");
  assert.equal(urgencyLine("regular"), "דחיפות: רגיל — נא לאשר תאריך אספקה");

  const mail = (urgency: "regular" | "urgent") => orderMailText({ no: "26/R00001", company: "אות הזהב", confirmText: "נא לאשר את קבלת ההזמנה ואת מועד האספקה בהשבה למייל זה", urgency, sender: "משרד" });
  assert.deepEqual(mail("urgent").split("\n"), ["שלום,", "", "מצורפת הזמנת רכש מס׳ 26/R00001 מאות הזהב.", urgencyLine("urgent"), "נא לאשר את קבלת ההזמנה ואת מועד האספקה בהשבה למייל זה", "", "תודה,", "משרד", "אות הזהב"]);
  assert.match(mail("regular"), /דחיפות: רגיל — נא לאשר תאריך אספקה/);
  assert.equal(mailSubject("26/R00001", "אות הזהב", "regular"), "הזמנת רכש 26/R00001 · אות הזהב", "the subject of a regular order is as it was");
  assert.equal(mailSubject("26/R00001", "אות הזהב", "urgent"), "דחוף · הזמנת רכש 26/R00001 · אות הזהב");

  // הקובץ: ברגיל — בדיוק הביטוי שהיה (הערה, או "הזמנת רכש <מספר> · GOLD FLOW")
  assert.equal(fileDetails("", "26/R00001", "regular"), "הזמנת רכש 26/R00001 · GOLD FLOW");
  assert.equal(fileDetails("לתאם עם אמג'ד", "26/R00001", "regular"), "לתאם עם אמג'ד");
  assert.equal(fileDetails("", "", "regular"), "הזמנת רכש  · GOLD FLOW", "even with no number, as before");
  assert.equal(fileDetails("", "26/R00001", "urgent"), "דחוף · הזמנת רכש 26/R00001 · GOLD FLOW");
  assert.equal(fileDetails("לתאם עם אמג'ד", "26/R00001", "urgent"), "דחוף · לתאם עם אמג'ד");
});

const base = {
  letterhead: ['אות הזהב תעשיות אריזות ודפוס בע"מ'],
  numberText: "26/R00001",
  docDate: "2026-11-17",
  supplierName: "ג.ר",
  supplierKey: "30500",
  lines: [{ itemKey: "A1", itemName: "דבק", details: "", qty: 4, unit: "", price: 7.6, currency: 'ש"ח', due: "2026-11-24" }],
  note: "",
  confirmText: "נא לאשר",
  signer: { name: "הבעלים", image: "" },
};

test("the PDF carries the level under the supplier, with the request to confirm a date; an urgent one says so; the document is still one valid A4 page", async () => {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const { PDFDocument } = await import("pdf-lib");
  const text = async (urgency?: "regular" | "urgent") => {
    const pdf = await poPdf({ ...base, ...(urgency ? { urgency } : {}) });
    assert.equal((await PDFDocument.load(pdf)).getPageCount(), 1);
    const t = await extractText(await getDocumentProxy(new Uint8Array(pdf)), { mergePages: true });
    return String(t.text);
  };
  // הטקסט בעברית יוצא מה־PDF בסדר חזותי (מילים מהסוף להתחלה)
  const regular = await text("regular");
  const urgent = await text("urgent");
  assert.match(regular, /רגיל :דחיפות/);
  assert.doesNotMatch(regular, /דחוף :דחיפות/);
  assert.match(urgent, /דחוף :דחיפות/);
  assert.match(urgent, /הדחיפות לפי אספקה תאריך לאשר נא/);
  assert.match(await text(), /רגיל :דחיפות/, "no level given: regular");
});

async function setup(name: string) {
  const owner = `pu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "הבעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  must(await api.createOperator({ name: "משרד", email: `adm-${crypto.randomUUID().slice(0, 5)}@t.test`, password: "12345678", role: "manager", roles: ["admin"] } as never));
  const admin = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'משרד' and m.plant_id = $1`, [p.plantId]))[0] as { user_id: string }).user_id;
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(p.plantId, sent, {});
  const head = { supplierKey: "30500", supplierName: "ג.ר", due: "2026-12-01", note: "", internalNote: "" };
  const line = { itemKey: "GR-100", itemName: "שירות ג.ר", details: "", qty: 2, unit: "", price: 50, currency: 'ש"ח', due: null, jobNo: "", requestId: null, lastPrice: null, lastCurrency: null, lastNumber: null, lastDate: null };
  return { p, owner, admin, sent, head, line };
}

test("through the database: regular by default; the choice is saved, logged and shown in the list; an unknown value is refused; the same order as a file differs only in the details field; the mail and the PDF of an urgent order say so", async () => {
  const f = await setup("מפעל דחיפות");
  const { id } = must(await pu.purchaseDraft({ requestIds: [] }));
  // טיוטה חדשה, ושמירה בלי רמה (כמו שהמסך הישן שלח): רגיל
  assert.equal(must(await pu.purchaseOrder(id)).head.urgency, "regular");
  let page = must(await pu.purchaseOrderSave({ id, head: f.head, lines: [f.line] }));
  assert.equal(page.head.urgency, "regular");
  assert.equal(page.events.filter((e) => /הדחיפות/.test(e.text)).length, 0, "no event while it stays regular");
  assert.match(err(await pu.purchaseOrderSave({ id, head: { ...f.head, urgency: "asap" } as never, lines: [f.line] })), /רמת דחיפות לא מוכרת/);
  assert.equal(must(await pu.purchaseOrder(id)).head.urgency, "regular", "a refused value changes nothing");

  // קובץ להזמנה הרגילה
  must(await pu.purchaseApprove({ id }));
  const regularFile = must(await pu.purchaseOrderFile({ id }));
  const listed = must(await pu.purchaseToday({ read: false })).orders.find((o) => o.id === id)!;
  assert.equal(listed.urgency, "regular");

  // דחוף: שמירה אחרי אישור חוזרת לטיוטה (אישור מחדש), הרמה נרשמת ביומן, והרשימה מראה אותה
  page = must(await pu.purchaseOrderSave({ id, head: { ...f.head, urgency: "urgent" } as never, lines: [f.line] }));
  assert.equal(page.status, "draft");
  assert.equal(page.head.urgency, "urgent");
  assert.ok(page.events.some((e) => e.text === "רמת הדחיפות שונתה · דחוף"), JSON.stringify(page.events.map((e) => e.text)));
  must(await pu.purchaseApprove({ id }));
  assert.equal(must(await pu.purchaseToday({ read: false })).orders.find((o) => o.id === id)!.urgency, "urgent");
  const urgentFile = must(await pu.purchaseOrderFile({ id }));
  assert.equal(urgentFile.number, regularFile.number, "the same number: only the level changed");

  // הקובץ: בדיוק שדה אחד שונה — "פרטים" (שורה 13), ומתחיל ב"דחוף"
  const a = Buffer.from(regularFile.doc, "base64").toString("latin1").split("\r\n")[0]!;
  const b = Buffer.from(urgentFile.doc, "base64").toString("latin1").split("\r\n")[0]!;
  assert.equal(a.length, b.length);
  const diff = [...a].map((ch, i) => (ch === b[i] ? -1 : i)).filter((i) => i >= 0);
  assert.ok(diff.length > 0);
  assert.ok(diff[0]! >= 56 && diff.at(-1)! < 306, `only inside the details field (positions ${diff[0]}..${diff.at(-1)})`);
  assert.equal(Buffer.from(regularFile.prm, "base64").toString("latin1"), Buffer.from(urgentFile.prm, "base64").toString("latin1"), "the PRM is the same");
  // הפרטים בקובץ הדחוף מתחילים ב"דחוף" (cp1255: ד ח ו ף); ברגיל — לא
  const bytes = (rec: string) => [...Buffer.from(rec, "latin1").subarray(56, 60)];
  assert.deepEqual(bytes(b), [0xe3, 0xe7, 0xe5, 0xf3]);
  assert.notDeepEqual(bytes(a), [0xe3, 0xe7, 0xe5, 0xf3]);

  // PDF ומייל לספק: ההזמנה הדחופה אומרת זאת
  must(await pu.purchaseOrderFile({ id }));
  const apply = await import("@/modules/purchasing/server/apply.server");
  const view = must(await pu.purchaseOrder(id));
  await apply.applyPurchasing(
    f.p.plantId,
    [{ lineId: 195000, docId: 99400, number: view.number!, date: israelYmd(), accountKey: "30500", accountName: "ג.ר", line: 1, itemKey: "GR-100", itemName: "שירות ג.ר", details: "", qty: 2, open: 2, closed: 0, received: 0, receivedAt: null, due: "2026-12-01", price: 50, currency: 'ש"ח', docClosed: false }],
    { at: new Date().toISOString() },
  );
  asUser(f.owner);
  must(await pu.purchaseSettingsSave({ mailOn: true, mailSuppliers: "30500", letterhead: 'אות הזהב תעשיות אריזות ודפוס בע"מ', confirmText: "" }));
  asUser(f.admin);
  must(await pu.purchaseSend({ id, emails: "user91@example.com" }));
  const mail = f.sent[0]!.mail!;
  assert.equal(mail.subject, `דחוף · הזמנת רכש ${poNumberText(view.number)} · אות הזהב תעשיות אריזות ודפוס בע"מ`);
  assert.match(mail.text, /דחיפות: דחוף — נא לאשר תאריך אספקה לפי הדחיפות/);
  assert.equal(mail.attachments?.[0]?.content.subarray(0, 5).toString("latin1"), "%PDF-");
});
