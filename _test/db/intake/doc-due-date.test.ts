// תאריך האספקה מהמסמך ('ת. אספקה'), ושורת המפרט בפרטים (בעלים 18.11.2026, אחר הצהריים):
// • לקוח ג 26/00082: במסמך 18/11, נכנס 13/12. לקוח ד 26/00105: במסמך 08/12, נכנס 16/12. שני התאריכים שנכנסו הם בדיוק יום
//   הפתיחה + 20 ימי עבודה (15/11 → 13/12, 18/11 → 16/12): התאריך שבמסמך לא הגיע לטופס, וברירת המחדל נכנסה בשקט.
// • "DP400-W+PE KRAFTBACK" (שורת המפרט שמתחת לשורת הפריט) לא הגיע לשדה הפרטים.
//
// חשוב: שני המסמכים האמיתיים לא היו לפני מי שכתב את הבדיקות. 26/00082 ו־26/00105 הם מספרי ההזמנה ב־GOLD FLOW, לא של הלקוח.
// הטקסטים כאן נבנו מהעובדות שנמסרו (התווית 'ת. אספקה', התאריכים, שורת המפרט) בכמה כתיבים אפשריים — לא מהפריסה האמיתית.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { parseCustc } from "@/lib/mes/po-templates/custc";
import { businessDue, documentDue } from "@/lib/mes/rules/business-days";
import { deliveryDateInText } from "@/lib/mes/rules/doc-due";
import { CUSTC_TAX_ID } from "@/lib/mes/rules/custc-sheets";
import { headerDue, NO_DOC_DUE_NOTE, noDueNote, withDocumentDates, withNoDueNote } from "@/lib/mes/rules/intake-dates";
import { lineSpec, specLinesFromText, specRow, withLineSpecs } from "@/lib/mes/rules/po-spec";
import { applyScan, orderPrompt } from "@/lib/mes/scan-read";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
// השער המדומה: "הזמנה" כשיש PO- במייל
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  const orderNo = texts.slice(1).join("\n").match(/PO-[\w-]+/)?.[0] ?? "";
  const content = JSON.stringify({ isOrder: Boolean(orderNo), reason: "הזמנת רכש מלקוח", customer: "לקוח ד", orderNo, items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SPEC = "DP400-W+PE KRAFTBACK";
const NOV15 = new Date(2026, 10, 15);
const NOV18 = new Date(2026, 10, 18);

test("the two real cases: what was entered is exactly opening + 20 workdays — the document's date never reached the form", () => {
  assert.equal(businessDue(NOV15), "2026-12-13", "Custc 26/00082: 13/12 entered, 18/11 in the document");
  assert.equal(businessDue(NOV18), "2026-12-16", "Michlei Zahav 26/00105: 16/12 entered, 08/12 in the document");
  // כשהתאריך כן נקרא, הטופס משאיר אותו — גם בתוך 20 ימי העבודה
  assert.equal(documentDue("", "2026-11-18", NOV15).due, "2026-11-18");
  assert.equal(documentDue("", "2026-12-08", NOV18).due, "2026-12-08");
});

test("the label 'ת. אספקה' in every spelling, in both orders, on the same row; with and without a year; never a date before the order's date, never 'כתובת אספקה'", () => {
  const opened = "2026-11-15";
  for (const row of [
    "ת. אספקה: 18/11/26",
    "ת.אספקה 18/11/2026",
    "ת אספקה : 18.11.26",
    "ת' אספקה 18/11/26",
    "תא' אספקה: 18/11/26",
    "תאריך אספקה: 18/11/2026",
    "תאריך אספקה מבוקש: 18/11/26",
    "תאריך האספקה 18-11-2026",
    "מועד אספקה: 18/11/26",
    "לאספקה עד 18/11/26",
    "אספקה עד תאריך 18/11",
    "ת. אספקה: 18/11",
    "Delivery Date: 18/11/2026",
    "Requested delivery date 18.11.26",
    "Date Required: 18/11/26",
    // שכבת טקסט מימין לשמאל: התאריך לפני התווית, ולפעמים גם המילים של התווית בסדר הפוך
    "18/11/26 :ת. אספקה",
    "18/11/26 ת.אספקה",
    "18/11/2026 :אספקה תאריך",
    "18/11/26 אספקה .ת",
    "18/11/26 :מבוקש אספקה תאריך",
    "תנאי תשלום: שוטף + 60   ת. אספקה: 18/11/26   מחסן: ראשי",
  ])
    assert.equal(deliveryDateInText(`הזמנת רכש\nתאריך: 15/11/26\n${row}\nסה"כ 1,950.00`, opened), "2026-11-18", row);

  // לא תאריך אספקה
  for (const row of ["כתובת אספקה: הרצל 18/11 נתניה", "מקום אספקה: מחסן 3", "תאריך: 15/11/26", "תאריך הזמנה: 18/11/26", "תנאי אספקה: עד הבית", "אספקה: 2 משטחים", "ת. אספקה: לפי תיאום"])
    assert.equal(deliveryDateInText(row, opened), "", row);
  // לקוח א מדפיסה "תא' אספקה 31/12/25" בכל הזמנה: לפני תאריך ההזמנה — מילוי של התוכנה
  assert.equal(deliveryDateInText("תא' אספקה 31/12/25", "2026-11-10"), "");
  assert.equal(deliveryDateInText("תא' אספקה 31/12/25\nת. אספקה: 20/11/26", "2026-11-10"), "2026-11-20", "the next label on the document is read");
  // תאריך שאינו קיים בלוח
  assert.equal(deliveryDateInText("ת. אספקה: 31/02/2027", opened), "");
  // בלי שנה: השנה של ההזמנה; ינואר בהזמנה של דצמבר — השנה הבאה; בלי תאריך הזמנה ובלי "היום" — לא מנחשים
  assert.equal(deliveryDateInText("ת. אספקה: 08/12", "2026-11-18"), "2026-12-08");
  assert.equal(deliveryDateInText("ת. אספקה: 05/01", "2026-12-20"), "2027-01-05");
  assert.equal(deliveryDateInText("ת. אספקה: 08/12"), "");
  assert.equal(deliveryDateInText("אספקה עד 17/11", "", "2026-11-18"), "2026-11-17", "a mail read a day later: still this year");
});

/** לקוח ג, כמו שנבנה מהעובדות: תאריך ההזמנה 15/11/26, 'ת. אספקה' 18/11/26 בראש המסמך, ושורת המפרט מתחת לשורת המוצר */
const CUSTC = [
  'לקוח ג בע"מ ח.פ. 519000053',
  "הזמנת רכש מספר PO263046",
  "תאריך: 15/11/26",
  "ת. אספקה: 18/11/26",
  'לכבוד אות הזהב תעשיות אריזות ודפוס בע"מ',
  "1 DK-3046 קרטון מודפס 2.500 אלף 780.00 1,950.00",
  SPEC,
  "2 70021 הדפסה 70*100 2,500 פע'",
  'סה"כ לפני מע"מ 1,950.00',
  'מע"מ 18% 351.00',
  'סה"כ לתשלום 2,301.00',
].join("\n");

test("Custc (26/00082): 'ת. אספקה: 18/11/26' in the header is the order's date — the template and the general reader both read it, and the form opens with 18/11, not 13/12; the spec line reaches the line's details and its material", () => {
  // כך זה נשבר: "תאריך: 15/11/26" ומתחתיו "ת. אספקה: 18/11/26" — הקורא לקח את התאריך שלפני התווית (תאריך ההזמנה), הוא יצא
  // שווה לתאריך ההזמנה ונזרק (rules/intake-dates), וההזמנה נשארה בלי תאריך → פתיחה + 20 ימי עבודה
  const general = pullPurchaseOrder(CUSTC);
  assert.equal(general.openedOn, "2026-11-15");
  assert.equal(general.dueDate, "2026-11-18");
  const mz = pullPurchaseOrder('לקוח ד בע"מ\nהזמנת רכש\nתאריך: 18/11/2026\nת. אספקה: 08/12/2026\nלכבוד אות הזהב');
  assert.deepEqual([mz.openedOn, mz.dueDate], ["2026-11-18", "2026-12-08"]);
  // גם כשכל תא בשורה משלו (התווית בשורה אחת, התאריך בבאה): התאריך שאחרי התווית, לא תאריך ההזמנה שלפניה
  const cells = pullPurchaseOrder("הזמנת רכש\nתאריך: 18/11/2026\nתאריך אספקה\n08/12/2026");
  assert.deepEqual([cells.openedOn, cells.dueDate], ["2026-11-18", "2026-12-08"]);
  // הכתיבים שנקראו קודם נקראים כמו קודם
  assert.equal(pullPurchaseOrder("תאריך: 01/11/2026\nתאריך אספקה 20/11/2026").dueDate, "2026-11-20");
  assert.equal(pullPurchaseOrder("תאריך: 01/11/2026\n20/11/2026 ת. אספקה").dueDate, "2026-11-20");

  const read = parseCustc({ text: CUSTC, taxIds: [CUSTC_TAX_ID], fileName: "" });
  assert.ok(read, "the template read the document");
  assert.equal(read.dueDate, "2026-11-18");
  assert.equal(read.lines.length, 1, "print + service merged into one line (D3)");
  const line = read.lines[0]!;
  assert.match(line.details, new RegExp(SPEC.replace(/[+]/g, "\\+")));
  // מה שהטופס מציע ביום הפתיחה (order.tsx applyPulled): התאריך מהמסמך
  const done = withDocumentDates(read, NOV15);
  assert.equal(documentDue(line.due, headerDue(done), NOV15).due, "2026-11-18");
  assert.equal((done.layoutNotes ?? []).some((n) => n.startsWith(NO_DOC_DUE_NOTE)), false);
  // והמפרט של השורה: החומר כמו שנכתב, והמשקל מתוכו
  const spec = withLineSpecs(done).lines[0]!.spec;
  assert.deepEqual([spec?.material, spec?.gsm], [SPEC, "400"]);

  // תאריך לכל שורה קודם לתאריך שבראש (D1): שורה עם תאריך משלה שומרת אותו
  const perLine = parseCustc({ text: CUSTC.replace("1,950.00\nDP400", "1,950.00 25/11/26\nDP400").replace("2,500 פע'", "2,500 פע' 25/11/26"), taxIds: [CUSTC_TAX_ID], fileName: "" });
  assert.ok(perLine);
  assert.equal(documentDue(perLine.lines[0]!.due, headerDue(perLine), NOV15).due, "2026-11-25");
});

test("Michlei Zahav (26/00105): the AI reader is now asked for the order's delivery date, and a label in the text it copied is read without it — 08/12, not 16/12", () => {
  // ההנחיה שואלת על תאריך של ההזמנה כולה (עד עכשיו רק תאריך של שורה), ועל שורת המפרט שמתחת לפריט
  const prompt = orderPrompt();
  assert.match(prompt, /dueDate \(top level\): the delivery date of the whole order/);
  assert.match(prompt, /"openedOn":"YYYY-MM-DD","dueDate":"YYYY-MM-DD"/);
  assert.match(prompt, /DP400-W\+PE KRAFTBACK/);

  const line = { itemCode: "MZ-4471", productName: "מארז קרטון", details: "", qty: "3000", unitPrice: "1.25", lineTotal: "3750" };
  const base = { docType: "customer_order", customer: "לקוח ד בע\"מ", orderNo: "PO-4471", openedOn: "2026-11-18", lines: [line] };
  // 1. המודל החזיר את התאריך של ההזמנה
  const said = applyScan(JSON.stringify({ ...base, dueDate: "2026-12-08", text: "" }));
  assert.equal(said?.dueDate, "2026-12-08");
  // 2. המודל לא החזיר, אבל התווית בטקסט שהעתיק
  const copied = applyScan(JSON.stringify({ ...base, text: "הזמנת רכש PO-4471\nתאריך: 18/11/2026\nתאריך אספקה מבוקש: 08/12/2026\nMZ-4471 מארז קרטון 3,000" }));
  assert.equal(copied?.dueDate, "2026-12-08");
  assert.equal(documentDue(copied!.lines[0]!.due, headerDue(withDocumentDates(copied!, NOV18)), NOV18).due, "2026-12-08");
  // 3. תאריך של שורה קודם (D1)
  const perLine = applyScan(JSON.stringify({ ...base, dueDate: "2026-12-08", lines: [{ ...line, due: "2026-12-01" }], text: "" }));
  assert.equal(documentDue(perLine!.lines[0]!.due, headerDue(perLine!), NOV18).due, "2026-12-01");
  // 4. "תאריך אספקה" שהמודל החזיר והוא לפני תאריך ההזמנה (לקוח א: 31/12/25) — לא תאריך אספקה
  assert.equal(applyScan(JSON.stringify({ ...base, dueDate: "2025-12-31", text: "" }))?.dueDate, "");
  // 5. שורת המפרט שהמודל העתיק לטקסט אבל לא לפרטים: נכנסת לפרטים של השורה לפי המק״ט
  const spec = applyScan(JSON.stringify({ ...base, text: `MZ-4471 מארז קרטון 3,000 1.25 3,750.00\n${SPEC}\nסה"כ 3,750.00` }));
  assert.equal(spec?.lines[0]?.details, SPEC);
});

test("the spec line under an item row goes to that line's details: only a material line, once, and only for the item it sits under", () => {
  assert.equal(specRow(SPEC), SPEC);
  assert.equal(specRow("חומר: דופלקס גב אפור 350 גרם"), "חומר: דופלקס גב אפור 350 גרם");
  assert.equal(specRow("GC1 300"), "GC1 300");
  // לא שורת מפרט: שורת פריט (כמות / כסף / תאריך), תווית אחרת, משפט, שורה בלי חומר
  for (const row of ["1 DK-3046 קרטון דופלקס 2.500 אלף 780.00 1,950.00", "דופלקס 350 גרם 3,000 יח'", "DP400-W 18/11/26", "הערות: להדפיס על דופלקס 350 גרם", "נא לשים לב שהקרטון הוא דופלקס 350 גרם ולא כמו בפעם הקודמת שקיבלנו", "KRAFTBACK", "PO263046", ""])
    assert.equal(specRow(row), "", row);
  assert.deepEqual(lineSpec(SPEC), { material: SPEC, gsm: "400" });
  // הכתיב הקודם לא השתנה
  assert.deepEqual(lineSpec("DP-320 גב לבן"), { material: "DP-320 גב לבן", gsm: "320" });

  const lines = [
    { itemCode: "DK-3046", description: "קרטון מודפס", details: "" },
    { itemCode: "DK-3047", description: "קרטון חלק", details: "למינציה מט" },
    { itemCode: "DK-3048", description: "קרטון DP350-W", details: "" },
  ];
  const text = ["1 DK-3046 קרטון מודפס 2.500 אלף", SPEC, "2 DK-3047 קרטון חלק 1.000 אלף", "", "GC1 300", "3 DK-3048 קרטון 1.000 אלף", "DP350-W", 'סה"כ 1,950.00'].join("\n");
  const got = specLinesFromText(lines, text);
  assert.deepEqual(got.map((l) => l.details), [SPEC, "למינציה מט\nGC1 300", ""], "what is already written in the description is not repeated");
  // פעמיים — לא נוסף שוב; מק״ט שלא בטקסט — כמו שהוא
  assert.deepEqual(specLinesFromText(got, text).map((l) => l.details), got.map((l) => l.details));
  assert.deepEqual(specLinesFromText([{ itemCode: "ZZ-1", description: "", details: "" }], text)[0]!.details, "");
});

const order = (dueDate: string, dues: string[], openedOn = "2026-11-18"): PulledOrder => ({
  ...pullPurchaseOrder(""),
  customer: "לקוח ד",
  orderNo: "PO-4471",
  openedOn,
  dueDate,
  lines: dues.map((due, i) => ({ itemCode: `MZ-${i + 1}`, barcode: "", description: "מארז", qty: "1000", unitPrice: "1", due, details: "" })),
});

test("no delivery date in the document: the default is never silent — the item says so, and says which lines", () => {
  assert.equal(noDueNote(order("", ["", ""])), `${NO_DOC_DUE_NOTE} – הוצע יום הפתיחה + 20 ימי עבודה. לבדוק מול המסמך ולתקן לפני הפתיחה`);
  assert.match(noDueNote(order("", ["2026-12-08", "", ""])), /^תאריך אספקה לא נמצא במסמך לשורות 2, 3 – /);
  assert.match(noDueNote(order("", ["2026-12-08", ""])), /לשורה 2 – /);
  // יש תאריך מהמסמך לכל שורה (שלה, או של ראש ההזמנה): אין הערה
  assert.equal(noDueNote(order("2026-12-08", ["", ""])), "");
  assert.equal(noDueNote(order("", ["2026-12-08", "2026-12-10"])), "");
  assert.equal(noDueNote(order("", [])), "", "no lines: nothing to open");
  // תאריך "אספקה" בראש ששווה לתאריך ההזמנה אינו תאריך אספקה (rules/intake-dates) — ולכן גם זה "לא נמצא"
  assert.match(noDueNote(order("2026-11-18", [""])), /^תאריך אספקה לא נמצא במסמך – /);

  // אחרי הקריאה: ההערה ב־layoutNotes (מכאן לתור האישורים ולסיכום במסך ההזמנה), פעם אחת, ויורדת כשיש תאריך
  const noted = withDocumentDates(order("", [""]), NOV18);
  assert.deepEqual((noted.layoutNotes ?? []).filter((n) => n.startsWith(NO_DOC_DUE_NOTE)).length, 1);
  assert.deepEqual((withDocumentDates(noted, NOV18).layoutNotes ?? []).filter((n) => n.startsWith(NO_DOC_DUE_NOTE)).length, 1);
  assert.deepEqual(withNoDueNote({ ...noted, dueDate: "2026-12-08" }).layoutNotes, []);
  assert.equal(withDocumentDates(order("2026-12-08", [""]), NOV18).layoutNotes, undefined);
});

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, subject: string, body: string) => {
    const mime = [`Message-ID: <${messageId}>`, "From: Buyer <user107@example.com>", `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""].join("\r\n");
    inbox.set(next++, Buffer.from(mime));
  };
  const client: InboxClient = {
    uidValidity: 7,
    listNew: async (after, limit) => [...inbox.keys()].filter((u) => u > after).sort((a, b) => a - b).slice(0, limit),
    fetch: async (uid) => inbox.get(uid)!,
    label: async () => undefined,
    findUid: async () => null,
    trash: async () => undefined,
    close: async () => undefined,
  };
  setInboxOpener(async () => client);
  return { add };
}

test("through the Gmail inbox: an order whose mail says 'ת. אספקה: 08/12/2026' waits in the queue with that date and no note; one with no date waits with the note 'תאריך אספקה לא נמצא במסמך'", async () => {
  const uid = `dd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = (must(await api.bootstrap({ plantName: "מפעל תאריך מהמסמך" })) as { plantId: string }).plantId;
  await raw(`insert into customers (id, plant_id, name, email) values ($1, $2, 'לקוח ד', 'user107@example.com')`, [crypto.randomUUID(), p]);
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    box.add("d1@mz", "הזמנה PO-7101", 'הזמנה מספר PO-7101\nמק"ט BOX-1 כמות 3000\nת. אספקה: 08/12/2026');
    box.add("d2@mz", "הזמנה PO-7102", 'הזמנה מספר PO-7102\nמק"ט BOX-2 כמות 1000');
    assert.equal(must(await api.pullGmailNow()).saved, 2);
    const rows = (await raw(`select p.ambiguity, p.payload, m.subject from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1`, [p])) as { ambiguity: string; payload: string; subject: string }[];
    const of = (subject: string) => rows.find((r) => r.subject === subject)!;
    const dated = JSON.parse(of("הזמנה PO-7101").payload).order as PulledOrder;
    assert.equal(dated.dueDate, "2026-12-08");
    assert.doesNotMatch(of("הזמנה PO-7101").ambiguity, /תאריך אספקה לא נמצא/);
    assert.equal(documentDue(dated.lines[0]!.due, headerDue(dated), NOV18).due, "2026-12-08", "the form opens with the document's date");

    const bare = JSON.parse(of("הזמנה PO-7102").payload).order as PulledOrder;
    assert.equal(bare.dueDate, "");
    assert.match(of("הזמנה PO-7102").ambiguity, /תאריך אספקה לא נמצא במסמך – הוצע יום הפתיחה \+ 20 ימי עבודה/);
  } finally {
    setInboxOpener(null);
  }
});
