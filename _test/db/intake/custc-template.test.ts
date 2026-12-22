// התבנית של לקוח ג (P2): match + parse למסמך של ה־ERP ("הזמנת רכש מספר PO26xxxx", קובץ p<מספר>00622.pdf), ואחריהם D3.
//
// חשוב: קובצי ה־PDF של לקוח ג לא היו לפני מי שכתב את הבדיקות האלה. הטקסט כאן נבנה מהעובדות שבתוכנית — הכללים והמספרים שאומתו —
// ולא מהמסמך האמיתי: שורות עם רווחים בין העמודות, כמות צמודה ל"אלף" / "פע'", שני סכומים בשורת מוצר. מה שהבדיקות מוכיחות הוא
// שהקורא קורא רק מה שנסגר בחשבון ופוסל כל דבר אחר; לא שהוא יתאים לקובץ אמיתי. לזה צריך את הטקסט של 2–3 קבצים אמיתיים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readByTemplate, templateFor } from "@/lib/mes/po-templates/index";
import { CUSTC_NAME, custcOrderNo, custcRow, custcTableRow, parseCustc } from "@/lib/mes/po-templates/custc";
import { CUSTC_TAX_ID } from "@/lib/mes/rules/custc-sheets";

const doc = (text: string, fileName = "") => ({ text, taxIds: [CUSTC_TAX_ID], fileName });
const brief = (o: { lines: { itemCode: string; qty: string; unit?: string; unitPrice: string; due: string }[] } | null) => o?.lines.map((l) => [l.itemCode, l.qty, l.unit, l.unitPrice, l.due]);

/** PO263046 כמו שנבנה מהתוכנית: 2.5 אלף ב־780 לאלף = 1,950, שירות 2,500 גיליונות 70*100, אספקה 18/11/26 */
const PO263046 = [
  "לקוח ג בע\"מ ח.פ. 519000053",
  "הזמנת רכש מספר PO263046",
  "תאריך: 15/11/26",
  "לכבוד אות הזהב תעשיות אריזות ודפוס בע\"מ",
  "1 DK-3046 קרטון מודפס 2.500 אלף 780.00 1,950.00 18/11/26",
  "2 70021 הדפסה 70*100 2,500 פע' 18/11/26",
  "סה\"כ לפני מע\"מ 1,950.00",
  "מע\"מ 18% 351.00",
  "סה\"כ לתשלום 2,301.00",
].join("\n");

test("it is Custc's document: the header 'הזמנת רכש מספר PO26xxxx' in either word order; the order number also from the ERP file name; a text and a file that disagree are not accepted", () => {
  assert.equal(custcOrderNo("הזמנת רכש מספר PO263046"), "PO263046");
  assert.equal(custcOrderNo("PO262746 :מספר רכש הזמנת"), "PO262746", "a text layer in reversed word order");
  assert.equal(custcOrderNo("", "p26304600622.pdf"), "PO263046");
  assert.equal(custcOrderNo("הזמנת רכש מספר PO263046", "p26304600622.pdf"), "PO263046");
  assert.equal(custcOrderNo("הזמנת רכש מספר PO263046", "p26274600622.pdf"), "");
  assert.equal(custcOrderNo("הזמנת רכש 660391"), "", "another customer's purchase order");
  assert.equal(custcOrderNo("", "PO_153545.pdf"), "");
  assert.equal(templateFor(doc(PO263046))?.id, "custc");
  // הח.פ. של לקוח ג, אבל המסמך אינו הזמנת הרכש שלה (למשל דוח הזמנות פתוחות): התבנית לא קוראת אותו
  assert.equal(templateFor(doc("לקוח ג ח.פ. 519000053 דוח הזמנות פתוחות")), null);
  // בלי טקסט (הזמנה שקרא ה־AI מסריקה): הכללים של הלקוח עדיין חלים, לפי הח.פ.
  assert.equal(templateFor(doc(""))?.id, "custc");
});

test("a table row is read by what is written in it, not by column position, and only when its arithmetic closes", () => {
  assert.deepEqual(custcRow("1 DK-3046 קרטון מודפס 2.500 אלף 780.00 1,950.00 18/11/26"), {
    itemCode: "DK-3046", barcode: "", description: "קרטון מודפס", qty: "2.5", unitPrice: "780", due: "2026-11-18", details: "", unit: "thousand", priceUnit: 1000, lineTotal: "1950",
  });
  // אותה שורה בסדר עמודות הפוך (שכבת טקסט מימין לשמאל)
  const reversed = custcRow("18/11/26 1,950.00 780.00 אלף 2.500 קרטון מודפס DK-3046 1");
  assert.deepEqual([reversed?.itemCode, reversed?.qty, reversed?.unitPrice, reversed?.lineTotal, reversed?.due], ["DK-3046", "2.5", "780", "1950", "2026-11-18"]);
  // יחידות במחיר לאלף, ויחידות במחיר ליחידה
  assert.deepEqual([custcRow("DK-1 קרטון 2,500 יח' 780.00 1,950.00")?.unit, custcRow("DK-1 קרטון 2,500 יח' 780.00 1,950.00")?.priceUnit], ["units", 1000]);
  assert.equal(custcRow("DK-1 קרטון 2,500 יח' 0.78 1,950.00")?.priceUnit, 1);
  // שורת שירות: 700xx, גיליונות, גודל הגיליון נשאר בתיאור
  assert.deepEqual(custcRow("2 70021 הדפסה 70*100 2,500 פע' 18/11/26"), { itemCode: "70021", barcode: "", description: "הדפסה 70*100", qty: "2500", unitPrice: "", due: "2026-11-18", details: "", unit: "sheets" });
  assert.equal(custcRow("70034 למינציה PE חזית 70*100 פע' 2,688")?.qty, "2688");

  // לא נקרא: החשבון לא נסגר; אין מחיר; שני מק״טים; שורת שירות עם כסף; שירות באלפים; עמודות מודבקות בלי רווח
  assert.equal(custcRow("1 DK-3046 קרטון מודפס 2.500 אלף 780.00 1,900.00"), null);
  assert.equal(custcRow("1 DK-3046 קרטון מודפס 2.500 אלף 1,950.00"), null);
  assert.equal(custcRow("1 DK-3046 DK-3047 קרטון 2.500 אלף 780.00 1,950.00"), null);
  assert.equal(custcRow("2 70021 הדפסה 70*100 2,500 פע' 250.00"), null);
  assert.equal(custcRow("2 70021 הדפסה 2.5 אלף"), null);
  assert.equal(custcRow("1DK-3046קרטון מודפס2.500אלף780.001,950.0018/11/26"), null);
  assert.equal(custcTableRow("סה\"כ לפני מע\"מ 1,950.00"), false, "a totals row is not a table row");
});

test("PO263046 from the text: 2,500 sheets at 0.78 for 18/11/26, read by the template with no AI, the customer by the company ID, and the sum equal to the document", () => {
  const read = readByTemplate(doc(PO263046, "p26304600622.pdf"));
  assert.deepEqual(brief(read), [["DK-3046", "2500", "sheets", "0.78", "2026-11-18"]]);
  assert.deepEqual([read?.orderNo, read?.customer, read?.taxId, read?.dueDate], ["PO263046", CUSTC_NAME, CUSTC_TAX_ID, "2026-11-18"]);
  assert.deepEqual(read?.lines[0]!.spec, { sheetW: "700", sheetL: "1000" });
  assert.deepEqual([read?.readBy?.source, read?.readBy?.template, read?.readBy?.confidence], ["template", "custc", 1]);
  assert.deepEqual([read?.totalsCheck?.ok, read?.totalsCheck?.docTotal, read?.totalsCheck?.linesTotal], [true, 1950, 1950]);
  assert.match(read?.lines[0]!.mergedFrom ?? "", /2\.5 אלף × 780 לאלף = 1,950 ₪\n70021 הדפסה 70\*100 · 2,500 גיל׳/);
});

test("the shared set and the two services, from the text: PO262746 3,225 → 1,075 × 3; PO262927 one job of 2,688", () => {
  const set = parseCustc(doc(["הזמנת רכש מספר PO262746", "1 DK-A קרטון 5.000 אלף 430.00 2,150.00", "2 DK-B קרטון 5.000 אלף 430.00 2,150.00", "3 DK-C קרטון 4.000 אלף 430.00 1,720.00", "4 70021 ציפוי למינציה 70*100 3,225 פע'", "סה\"כ לפני מע\"מ 6,020.00"].join("\n")));
  assert.deepEqual(brief(set), [["DK-A", "1075", "sheets", "2", ""], ["DK-B", "1075", "sheets", "2", ""], ["DK-C", "1075", "sheets", "1.6", ""]]);
  const two = parseCustc(doc(["הזמנת רכש מספר PO262927", "1 DK-2927 קרטון 8.000 אלף 420.00 3,360.00", "2 70021 למינציה BOPP גב 70*100 2,688 פע'", "3 70034 למינציה PE חזית 70*100 2,688 פע'", "סה\"כ לפני מע\"מ 3,360.00"].join("\n")));
  assert.deepEqual(brief(two), [["DK-2927", "2688", "sheets", "1.25", ""]]);
});

test("anything unexpected and the template steps aside (null): the usual reading and the AI go on", () => {
  const rows = PO263046.split("\n");
  const without = (re: RegExp) => rows.filter((r) => !re.test(r)).join("\n");
  assert.equal(parseCustc(doc(without(/הזמנת רכש מספר/))), null, "not Custc's header");
  assert.equal(parseCustc(doc(without(/70021/))), null, "no service line: the sheets are not known");
  assert.equal(parseCustc(doc(without(/DK-3046/))), null, "no product line");
  assert.equal(parseCustc(doc(without(/לפני מע"מ|לתשלום|מע"מ 18/))), null, "no document total to prove the lines");
  assert.equal(parseCustc(doc(PO263046.replace("סה\"כ לפני מע\"מ 1,950.00", "סה\"כ לפני מע\"מ 2,950.00").replace("2,301.00", "3,481.00"))), null, "the lines do not add up to the document");
  assert.equal(parseCustc(doc(PO263046.replace("780.00 1,950.00", "780.00 1,900.00"))), null, "a table row whose arithmetic does not close");
  assert.equal(parseCustc(doc(PO263046, "p26274600622.pdf")), null, "the file name says another order");
  // שורת טבלה שלא נקראה פוסלת את הכל, גם כשהשאר תקין
  assert.equal(parseCustc(doc(PO263046.replace("2 70021", "2 70021 70022"))), null);
  assert.equal(readByTemplate(doc(without(/70021/))), null);
});
