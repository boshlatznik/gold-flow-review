// המפרט מתוך מסמך ההזמנה (תוכנית הקליטה P1-6, 18.11.2026): מידות, חומר, גיליון, מבלט ואריזה שכתובים בשורה
// נכנסים לשדות המפרט הקיימים. עד עכשיו המפרט נשאר ריק כמעט בכל הזמנה חדשה.
// הערכים מהמקרים האמיתיים שבתוכנית (לקוח ד 73/051335, לקוח יג 1738, לקוח ב 5375, לקוח א, לקוח ג). קובצי הלקוחות עצמם
// לא על המחשב הזה ולא נכנסים ל־git: הניסוח והפריסה של השורות כאן נבנו מהערכים שבתוכנית וצריכים אימות מול ה־PDF.
// הפרטים של לקוח י (1855) הם הניסוח האמיתי, כמו ב־il-order.test.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { quickPull } from "@/lib/mes/order-read.server";
import { custaLines } from "@/lib/mes/rules/po-custa";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { parseSpec } from "@/lib/mes/catalog";
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { pullPurchaseOrder } from "@/lib/mes/po-read";
import { applyScan } from "@/lib/mes/scan-read";
import { cleanLineSpec, fillSpec, lineSpec, mergeSpecs, ourDieFormat, sharedSpec, specEmpty, withLineSpecs, withoutKeys } from "@/lib/mes/rules/po-spec";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const line = (over: Partial<PulledLine>): PulledLine => ({ itemCode: "—", barcode: "", description: "", qty: "1000", unitPrice: "", due: "", details: "", ...over });
const order = (lines: PulledLine[], over: Partial<PulledOrder> = {}): PulledOrder => ({ ...pullPurchaseOrder(""), customer: "לקוח", orderNo: "1", lines, ...over });

test("Michlei Zahav 73/051335: 362×278×30, DP-320 white back, 40 in a bundle", () => {
  // עמודות נפרדות ב־NextERP (אורך / רוחב / גובה, בחבילה/באריזה): ה־AI מחזיר אותן כתווית: ערך
  const columns = lineSpec("אורך: 362\nרוחב: 278\nגובה: 30\nבחבילה/באריזה: 40\nחומר: DP-320 גב לבן");
  assert.deepEqual(columns, { lengthMm: "362", widthMm: "278", heightMm: "30", material: "DP-320 גב לבן", gsm: "320", packUnits: "40" });
  // אותו דבר כשהוא כתוב ברצף בפרטים
  assert.deepEqual(lineSpec("מגש אירוח 362X278X30\nDP-320 גב לבן\n40 בחבילה"), columns);
  assert.deepEqual(lineSpec("אורך/רוחב/גובה: 362/278/30 · 40 בחבילה"), { lengthMm: "362", widthMm: "278", heightMm: "30", packUnits: "40" });
});

test("Brody 1738: white duplex 300 g, process + gloss lamination, die 126190", () => {
  const spec = lineSpec("קופסה\nדופלקס לבן 300 גר'\nפרוצס + למינציה מבריקה\nמבלט 126190");
  assert.deepEqual(spec, { material: "דופלקס לבן", gsm: "300", colorsFace: "4", lamination: "מבריק", die: "כן", dieTool: "126190" });
});

test("Custb 5375: Supplierx 290, 860 in a carton", () => {
  assert.deepEqual(lineSpec("בילרוד 290\n860 בקרטון"), { material: "בילרוד", gsm: "290", packType: "860 בקרטון" });
  assert.deepEqual(lineSpec("בקרטון: 860"), { packType: "860 בקרטון" });
  assert.deepEqual(lineSpec("עד 25 בחבילה"), { packType: "עד 25 בחבילה" }, "a ceiling is packing text, not units per bundle");
});

test("Custa: the customer's own die number (S068731) is a note on the spec — never our DOT, so no die is opened", () => {
  const spec = lineSpec("הדפסה + גימור\nמס' מבלט S068731");
  assert.equal(spec.dieTool, undefined, "not a DOT of ours");
  assert.equal(spec.die, undefined);
  assert.equal(spec.finishNote, "מס' מבלט אצל הלקוח: S068731");
  assert.equal(ourDieFormat("S068731"), false);
  assert.equal(ourDieFormat("SB72197"), false);
  for (const ours of ["126190", "DOT 164433", "Dot68997", "MY171593", "DGLW6583", "W9206", "LW9206", "X2542P", "MTA134511", "156195C"]) assert.equal(ourDieFormat(ours), true, ours);
});

test("Custa 660080 (the real file): each line carries their die number as a note, PP matte coating is the lamination, raised UV is not a varnish on our list", { skip: !fs.existsSync("_test/fixtures/po-660080.pdf") && "the file is not on this computer" }, async () => {
  const q = await quickPull(fs.readFileSync("_test/fixtures/po-660080.pdf"), "application/pdf", "po-660080.pdf");
  const lines = custaLines(q.body);
  assert.ok(lines && lines.length === 2);
  const got = withLineSpecs(order(lines));
  assert.deepEqual(got.lines[0]!.spec, { lamination: "מט", finishNote: "מס' מבלט אצל הלקוח: S080802-646X990-2" });
  assert.deepEqual(got.lines[1]!.spec, { finishNote: "מס' מבלט אצל הלקוח: S080802-646X990-2" });
  assert.equal(got.lines[0]!.details, "ציפוי פוליפרופילן מט", "the details stay as they were");
  // אותו מספר כשהוא כתוב בסדר הקריאה (קריאת AI)
  assert.equal(lineSpec("מס' מבלט: S080802-646X990-2").finishNote, "מס' מבלט אצל הלקוח: S080802-646X990-2");
});

test("Custc: the sheet size on the service line (70*100, 50*70) goes to the product lines", () => {
  assert.deepEqual(lineSpec("למינציה BOPP 70*100 פע' 2,688", { service: true }), { sheetW: "700", sheetL: "1000" });
  assert.deepEqual(lineSpec("הדפסה 50*70", { service: true }), { sheetW: "500", sheetL: "700" });
  assert.deepEqual(lineSpec("גיליון 72/102"), { sheetW: "720", sheetL: "1020" }, "next to the word, any line");
  assert.deepEqual(lineSpec("פוסטר 50*70"), {}, "a bare pair on a product line can be the product's own size: not read");
  const got = withLineSpecs(
    order([
      line({ itemCode: "DK-4411", description: "תווית עוטפת", qty: "5" }),
      line({ itemCode: "70021", description: "למינציה BOPP גב 70*100", details: "פע' 2,688" }),
      line({ itemCode: "70034", description: "למינציה PE חזית 70*100", details: "פע' 2,688" }),
    ]),
  );
  assert.deepEqual(got.lines[0]!.spec, { sheetW: "700", sheetL: "1000" });
  // שתי שורות שירות עם גודל שונה — לא ברור איזה גיליון של המוצר
  const mixed = withLineSpecs(
    order([line({ itemCode: "DK-1", description: "תווית" }), line({ itemCode: "70021", description: "למינציה 70*100" }), line({ itemCode: "70034", description: "הדפסה 50*70" })]),
  );
  assert.equal(mixed.lines[0]!.spec, undefined);
});

test("Custj 1855 (real wording): die after 'מבלט' / 'מבלט חדש', size in cm stays out when it is not a product triple", () => {
  const d2 = ["PK-DLSMBO מקט :שם עבודה", "34.5/34.5 מס", "קרטון איפלוט לבן ללא הדפסה", "גימור:", "ריצת שטנץ", "מבלט 159018", "מסופק פרוס ללא קיפול והקמה"].join("\n");
  const d3 = ["שם עבודה: מקט PK-DLLABOX", "34.5/46 מס", "קרטון איפלוט לבן ללא הדפסה", "ריצת שטנץ", "מבלט חדש 183640", "מסופק שטוח ללא קיפול"].join("\n");
  assert.deepEqual(lineSpec(d2), { die: "כן", dieTool: "159018" });
  assert.deepEqual(lineSpec(d3), { die: "כן", dieTool: "183640" });
});

test("nothing written, nothing read: no guess from plain text, an item code, a date, a quantity or a carton formula", () => {
  assert.deepEqual(lineSpec(""), {});
  assert.deepEqual(lineSpec("קופסת מתנה לחג, לפי דוגמה מאושרת"), {});
  // מק״ט אינו מבלט (V1210, US10, PAC16002-D2), וגם לא מספר ההזמנה
  assert.deepEqual(lineSpec("PAC STAGE V1210 US10 PAC16002-D2 הזמנה 660391"), {});
  // תאריך אינו מידות; "250 יח'" אינו משקל נייר; פירוט קרטונים ומידות קרטון מאסטר אינם מידות המוצר
  assert.deepEqual(lineSpec("ת.אספקה 02/12/26 · 12.11.2026"), {});
  assert.deepEqual(lineSpec("בריסטול 250 יח'"), { material: "בריסטול" });
  assert.deepEqual(lineSpec("4 X 5*320 + 1 X (3*320 + 1*100)"), {});
  assert.deepEqual(lineSpec("קרטון מאסטר 510*360*270 בלי לוגו"), {});
  // מידות קטנות בלי יחידה: לא ברור אם מ״מ או ס״מ — ריק. עם יחידה — מומר למ״מ
  assert.deepEqual(lineSpec("36.2x27.8x3"), {});
  assert.deepEqual(lineSpec('36.2x27.8x3 ס"מ'), { lengthMm: "362", widthMm: "278", heightMm: "30" });
  // שני חומרים / שני מבלטים שונים בשורה אחת — לא חד־משמעי
  assert.deepEqual(lineSpec("דופלקס 300 גרם או בריסטול 350 גרם"), {});
  assert.deepEqual(lineSpec("מבלט 126190, מבלט 159018"), {});
  // שלילה: "ללא למינציה", "בלי לכה UV"
  assert.deepEqual(lineSpec("ללא למינציה מבריקה, בלי לכה UV"), {});
  // פרוצס עם פנטון: לא ברור כמה צבעים
  assert.deepEqual(lineSpec("פרוצס + פנטון 485"), {});
  assert.deepEqual(lineSpec("לכה מים, 5 צבעים"), { varnish: "לכה מים", colorsFace: "5" });
});

test("the order: each line gets its own spec; the AI's separate columns fill what the text did not say; a single line also reads the notes", () => {
  const got = withLineSpecs(
    order([
      line({ itemCode: "A", description: "מגש", details: "362X278X30", spec: { packUnits: "40", lengthMm: "999", bogus: "x" } }),
      line({ itemCode: "B", description: "מכסה", details: "בלי מפרט" }),
    ]),
  );
  assert.deepEqual(got.lines[0]!.spec, { lengthMm: "362", widthMm: "278", heightMm: "30", packUnits: "40" }, "the text wins, the column fills, an unknown key is dropped");
  assert.equal(got.lines[1]!.spec, undefined);
  const one = withLineSpecs(order([line({ itemCode: "A", description: "קופסה" })], { notes: "דופלקס לבן 300 גר'\nלמינציה מט" }));
  assert.deepEqual(one.lines[0]!.spec, { material: "דופלקס לבן", gsm: "300", lamination: "מט" });
  const two = withLineSpecs(order([line({ itemCode: "A" }), line({ itemCode: "B" })], { notes: "דופלקס לבן 300 גר'" }));
  assert.equal(two.lines[0]!.spec, undefined, "with several products the notes do not say which one");
});

test("the form: a value all lines share goes to the order head, the rest stays on the line; only empty fields are filled", () => {
  const specs = [
    { material: "דופלקס לבן", gsm: "300", lengthMm: "362", packUnits: "40" },
    { material: "דופלקס לבן", gsm: "300", lengthMm: "200" },
  ];
  const shared = sharedSpec(specs);
  assert.deepEqual(shared, { material: "דופלקס לבן", gsm: "300" });
  assert.deepEqual(withoutKeys(specs[0], ["material", "gsm"]), { lengthMm: "362", packUnits: "40" });
  assert.deepEqual(sharedSpec([{ packUnits: "40" }]), {}, "a field the head has no place for stays on the line");
  assert.deepEqual(fillSpec({ material: "כרומו", gsm: "", varnish: "אין", die: "לא" }, { material: "דופלקס", gsm: "300", varnish: "UV", die: "כן" }), { material: "כרומו", gsm: "300", varnish: "UV", die: "כן" });
  assert.ok(specEmpty("אין") && specEmpty("לא") && specEmpty(" ") && !specEmpty("UV"));
  assert.deepEqual(mergeSpecs([{ material: "דופלקס" }, { material: "כרומו", lamination: "מט" }, undefined]), { material: "דופלקס", lamination: "מט" });
  assert.deepEqual(cleanLineSpec({ gsm: 300, material: " דופלקס ", unitPrice: "1", internalNote: "x" }), { gsm: "300", material: "דופלקס" });
});

test("AI read: columns the model returns as the line's 'spec' become the line's spec; details stay the customer's text", () => {
  const reply = JSON.stringify({
    customer: "לקוח ד",
    taxId: "519000129",
    orderNo: "73/051335",
    lines: [
      { itemCode: "52247", productName: "מגש אירוח", details: "הדפסה לפי קובץ", qty: "4000", unitPrice: "1.2", lineTotal: "4800.00", spec: "אורך: 362 | רוחב: 278 | גובה: 30 | בחבילה/באריזה: 40" },
      { itemCode: "52248", productName: "מכסה", details: "", qty: "4000", unitPrice: "0.8", lineTotal: "3200.00", spec: { אורך: 365, רוחב: 281, גובה: "12" } },
      { itemCode: "52249", productName: "חבק", details: "", qty: "4000", unitPrice: "0.2", lineTotal: "800.00" },
    ],
    text: "",
  });
  const pulled = applyScan(reply)!;
  assert.deepEqual(pulled.lines[0]!.spec, { lengthMm: "362", widthMm: "278", heightMm: "30", packUnits: "40" });
  assert.deepEqual(pulled.lines[1]!.spec, { lengthMm: "365", widthMm: "281", heightMm: "12" });
  assert.equal(pulled.lines[2]!.spec, undefined);
  assert.equal(pulled.lines[0]!.details, "הדפסה לפי קובץ", "nothing is written into the details");
});

test("opening the order: the line's spec fills the empty spec fields of its own job; what was typed in the order head wins", async () => {
  const uid = `spec-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מפרט מהמסמך" }));
  const orderNo = `PO-SPEC-${crypto.randomUUID().slice(0, 6)}`;
  must(
    await api.createPurchaseOrder({
      customer: "לקוח מפרט",
      orderNo,
      dueDate: addDaysYmd(israelYmd(), 40),
      orderSource: "הזמנת רכש",
      sourceRef: "",
      // בראש הטופס הוקלד חומר: הוא גובר על מה שנקרא מהמסמך, בכל השורות
      spec: { material: "כרומו", varnish: "אין", die: "לא" },
      registerCustomer: false,
      lines: [
        { itemCode: "S-1", description: "מגש", qty: 100, due: "", details: "", unitPrice: "", spec: { lengthMm: "362", widthMm: "278", heightMm: "30", material: "DP-320 גב לבן", gsm: "320", packUnits: "40", die: "כן", dieTool: "126190", internalNote: "לא שדה של מסמך" } },
        { itemCode: "S-2", description: "מכסה", qty: 100, due: "", details: "", unitPrice: "", spec: { lengthMm: "365", widthMm: "281", lamination: "מבריק", finishNote: "מס' מבלט אצל הלקוח: S068731" } },
        { itemCode: "S-3", description: "חבק", qty: 100, due: "", details: "", unitPrice: "" },
      ],
    } as never),
  );
  const rows = (await raw(`select item_code, spec, details from orders where order_no = $1 order by item_code`, [orderNo])) as { item_code: string; spec: string; details: string }[];
  const [a, b, c] = rows.map((r) => parseSpec(r.spec));
  assert.deepEqual(
    [a!.lengthMm, a!.widthMm, a!.heightMm, a!.material, a!.gsm, a!.packUnits, a!.die, a!.dieTool, a!.internalNote],
    ["362", "278", "30", "כרומו", "320", "40", "כן", "126190", ""],
  );
  assert.deepEqual([b!.lengthMm, b!.widthMm, b!.heightMm, b!.lamination, b!.finishNote, b!.dieTool, b!.die, b!.material], ["365", "281", "", "מבריק", "מס' מבלט אצל הלקוח: S068731", "", "לא", "כרומו"]);
  assert.deepEqual([c!.lengthMm, c!.gsm, c!.packUnits, c!.material], ["", "", "", "כרומו"], "a line with no spec gets only the order's");
  // סיכום המפרט של השורה (orders.details) כולל את מה שנקרא לה
  assert.match(rows[0]!.details, /כרומו 320 גרם/);
  assert.match(rows[0]!.details, /שטאנץ 126190/);
  assert.doesNotMatch(rows[2]!.details, /320|שטאנץ/);
  // מספר המבלט של הלקוח לא פתח מבלט במחסן
  const dies = (await raw(`select count(*)::int as n from dies where dot ilike '%068731%'`, [])) as { n: number }[];
  assert.equal(dies[0]!.n, 0);
});

test("a board grade with its coating and back ('DP400-W+PE KRAFTBACK', owner 18.11): the material as written, 400 g; the line printed under the item row reaches the item's details", () => {
  assert.deepEqual(lineSpec("DP400-W+PE KRAFTBACK"), { material: "DP400-W+PE KRAFTBACK", gsm: "400" });
  assert.deepEqual(lineSpec("קרטון מודפס\nDP400-W+PE KRAFTBACK"), { material: "DP400-W+PE KRAFTBACK", gsm: "400" });
  // שני חומרים שונים — עדיין לא ברור, נשאר ריק
  assert.equal(lineSpec("DP400-W+PE KRAFTBACK או GC1 300").material, undefined);
  const read = applyScan(JSON.stringify({ docType: "customer_order", customer: "לקוח ג", orderNo: "PO263046", lines: [{ itemCode: "DK-3046", productName: "קרטון מודפס", qty: "2500" }], text: "1 DK-3046 קרטון מודפס 2,500\nDP400-W+PE KRAFTBACK" }));
  assert.equal(read?.lines[0]?.details, "DP400-W+PE KRAFTBACK");
  assert.equal(withLineSpecs(read!).lines[0]?.spec?.material, "DP400-W+PE KRAFTBACK");
});
