// מעבר על הניסוחים שהמערכת למדה באתר (בעלים 1.11.2026: "תבדוק את כל הבקשות ותלמד"): כל ניסוח שהגיע ל־AI הוא מילה שחסרה במילון.
// עכשיו הכללים עונים לבדם, בלי AI ובלי תבנית. שמות בדויים בלבד. וגם מה שהמעבר מצא:
// "חשבוניות מתחילת החודש שעבר" פתח רק את החודש שעבר; תבנית עם "מהראשון {period} ועד העשרים" פתחה חודש שלם; "כמה כסף יש לנו אצל X" פתח הזמנות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { looksLikeAccountKey, wantsCustomer, type HashIntent } from "@/lib/mes/rules/hash-intent";
import { buildGazetteer, learnTemplate, matchTemplates, NO_REPORT, parseRequest, plainSearch, refuseRequest, vetAnswer } from "@/lib/mes/rules/hash-intent-index";

const TODAY = "2026-11-18";
const gaz = buildGazetteer([
  { key: "71128", name: "קרמיקה יפו", city: "" },
  { key: "71615", name: "מעדני הצפון", city: "" },
]);
const SEP = "2026-09-01..2026-09-30";
const OCT = "2026-10-01..2026-10-31";
const NOW = "2026-11-01..2026-11-18";
const WEEK = "2026-11-15..2026-11-18";
const LASTWEEK = "2026-11-08..2026-11-14";
const YEAR = "2026-01-01..2026-11-18";
const c = "קרמיקה יפו";
const m = "מעדני הצפון";

/** כמו hashInterpret, בלי AI: מה הכללים פתחו, הודעה, או שזה עובר ל־AI */
function rulesAlone(text: string): string {
  const parsed = parseRequest(text, TODAY, gaz);
  const candidate = parsed && wantsCustomer(parsed.intent) && !parsed.accounts?.length && !looksLikeAccountKey(parsed.intent.customer ?? "") ? parsed : null;
  const sure = parsed && !candidate && !(plainSearch(parsed.intent) && !parsed.accounts?.length) ? parsed : null;
  if (sure) {
    const i = sure.intent;
    return [i.report + (i.group ? `/${i.group}` : "") + (i.tab ? `/${i.tab}` : ""), i.customer, i.item, i.query, i.from ? `${i.from}..${i.to}` : ""].filter(Boolean).join(" ");
  }
  return refuseRequest(text, TODAY, gaz, !parsed) ? "message" : "AI";
}

test("learned: words that reached the AI are answered by the rules", () => {
  for (const [text, want] of [
    // debts
    ["מי באיחור בתשלומים", "debts"],
    ["מי מאחר בתשלום", "debts"],
    ["מי תקוע עם תשלומים", "debts"],
    ["מי נמצא בפיגור בתשלום", "debts"],
    ["אנא בפניי מצב החובות של הלקוחות", "debts"],
    ["איפה הכסף של הלקוחות", "debts"],
    ["מה מצב החובות של הלקוחות", "debts"],
    [`${c} ושואלים כמה הם חייבים עד עכשיו`, `customer/debt ${c}`],
    [`${c} על הקו ושואלים מה היתרה`, `customer/debt ${c}`],
    [`מה מצב החשבון של ${c} מולנו`, `customer/debt ${c}`],
    [`כרטסת ${c} כולל יתרת פתיחה`, `customer/debt ${c}`],
    [`כמה ${c} חייבים לנו נכון להיום`, `customer/debt ${c}`],
    [`כמה ${c} חייבים בסך הכל`, `customer/debt ${c}`],
    [`תקפיץ לי את התשלומים של ${c}`, `customer/debt ${c}`],
    [`מה עם התשלומים של ${c}`, `customer/debt ${c}`],
    [`לפני הביקור אצל ${c} מה היתרה`, `customer/debt ${c}`],
    // money with a customer is the customer's debt, not the general card
    [`כמה כסף יש לנו אצל ${c}`, `customer/debt ${c}`],
    [`תזרוק לי מה המצב של ${c} מבחינת כסף`, `customer/debt ${c}`],
    // what they buy
    [`אילו מוצרים ${c} רגילים לקנות`, `customer/items ${c}`],
    [`מה ${c} נוהגים לקנות`, `customer/items ${c}`],
    [`מה קונה ${c} ובכמה יוצא`, `customer/items ${c}`],
    [`אילו מוצרים רוכשים ${c} ובאילו מחירים`, `customer/items ${c}`],
    [`המחירים האחרונים שחויבו ${c} לפי פריט`, `customer/items ${c}`],
    [`כמה עולה ל${c} הפריט הרגיל שלהם`, `customer/items ${c}`],
    // orders
    ["ממהר מה נכנס בספטמבר מבחינת הזמנות", `docs/orders ${SEP}`],
    ["מה נכנס החודש מבחינת הזמנות", `docs/orders ${NOW}`],
    [`יש על הקו את ${c} מה הם הזמינו`, `customer/orders ${c}`],
    // invoices
    ["תשפוך עליי את החשבוניות של ספטמבר", `docs/invoices ${SEP}`],
    [`תשמע בדרך לפגישה עם ${c} איזה חשבוניות הוצאנו`, `customer/invoices ${c}`],
    [`אילו חשבוניות יצאו על שם ${c}`, `customer/invoices ${c}`],
    // delivery notes
    [`בדרך ל${c} איזו סחורה יצאה בספטמבר`, `docs/notes ${c} ${SEP}`],
    ["מה שיצא בספטמבר מהרציף תעודות משלוח", `docs/notes ${SEP}`],
    ["מה יצא מהשער בספטמבר", `docs/notes ${SEP}`],
    ["תעודות משלוח שיצאו מהשער מתחילת ספטמבר", "docs/notes 2026-09-01..2026-11-18"],
    [`תעודות משלוח של ${c} בדרך לפגישה`, `customer/notes ${c}`],
    [`מתי הייתה אספקה אחרונה ל${c}`, `customer/notes ${c}`],
    // returns and credits
    ["אילו סחורות הוחזרו אלינו במהלך ספטמבר", `docs/returns ${SEP}`],
    ["מה חזר אלינו מהלקוחות בספטמבר", `docs/returns ${SEP}`],
    ["מה חזר אלינו מהלקו חות בחודש שעבר", `docs/returns ${OCT}`],
    // a colleague who asked isn't the customer
    ["דנה ביקשה שאבדוק מי נמצא בפיגור בתשלום", "debts"],
    [`דנה ביקשה שאבדוק אם היו זיכויים ל${c} בספטמבר`, `docs/credits ${c} ${SEP}`],
    ["יוסי ביקש שאבדוק זיכויים של החודש שעבר", `docs/credits ${OCT}`],
    ["דנה ביקשה שאחפש תעודה 88127", "search 88127"],
    ["יוסי ביקש שאבדוק קוד BOX1234 מי הזמין", "item BOX1234"],
    // a number
    ["הלקוח מחזיק חשבונית מספר 88127 ורוצה שאמצא", "search 88127"],
    ["תקפוץ להזמנה הפנימית 26/00431", "search 26/00431"],
    ["הלקוח אמר עכשיו בפגישה מספר ההזמנה שלו 88127", "search 88127"],
    ["חשבונית המס 88127 לביקורת", "search 88127"],
    ["המבלט DOT1234 איפה הוא היה בשימוש", "search DOT1234"],
    ["איפה עומדת פקע 245353", "search 245353"],
    ["העתק חשבונית 88127", "search 88127"],
    ["צריך העתק של חשבונית 88127", "search 88127"],
    // an item
    ["באילו הזמנות הופיע הפריט BOX1234", "item BOX1234"],
    ["ההזמנות שבהן הופיע הפריט BOX1234", "item BOX1234"],
    ['היסטוריית הזמנות על מק"ט BOX1234', "item BOX1234"],
    // customers
    ["הלקוחות של החברה", "customers"],
    ["קוד לקוח 71128", "customer/orders 71128"],
    // a listed customer and nothing else opens the card
    [`תפתח את ${c}`, `customer/orders ${c}`],
    // and more of what an agent says
    [`מה ${c} הזמינו לאחרונה`, `customer/orders ${c}`],
    [`תראה לי מה הזמינו ${m} השנה`, `docs/orders ${m} ${YEAR}`],
    ["אילו הזמנות נכנסו השבוע", `docs/orders ${WEEK}`],
    [`הזמנות של השבוע שעבר של ${c}`, `docs/orders ${c} ${LASTWEEK}`],
    [`מה יצא ל${c} השבוע`, `docs/notes ${c} ${WEEK}`],
    [`איזה סחורה קיבלו ${c} בחודש שעבר`, `docs/notes ${c} ${OCT}`],
    ["מה העמסנו אתמול", "docs/notes 2026-11-17..2026-11-17"],
    [`מה חויבו ${c} בספטמבר`, `docs/invoices ${c} ${SEP}`],
    [`איזה הצעות נתנו ל${c} השנה`, `docs/quotes ${c} ${YEAR}`],
    ["מי לוקח את BOX1234", "item BOX1234"],
    ["מתי הזמנה 88127 יוצאת", "search 88127"],
  ] as const) {
    assert.equal(rulesAlone(text), want, text);
  }
});

test("learned: a period said from a start runs until today, and a day in the last month is a day", () => {
  for (const [text, want] of [
    ["חשבוניות מתחילת החודש שעבר", "docs/invoices 2026-10-01..2026-11-18"],
    ["תעודות משלוח מתחילת השנה שעברה", "docs/notes 2025-01-01..2026-11-18"],
    ["משלוחים מתחילת השבוע שעבר", "docs/notes 2026-11-08..2026-11-18"],
    ["הזמנות מאז החודש שעבר", "docs/orders 2026-10-01..2026-11-18"],
    ["הזמנות החל מהחודש שעבר", "docs/orders 2026-10-01..2026-11-18"],
    // the month itself stays the month
    ["חשבוניות מהחודש שעבר", `docs/invoices ${OCT}`],
    ["חשבוניות של החודש שעבר", `docs/invoices ${OCT}`],
    // days in a month that wasn't named
    [`חשבוניות מס של ${c} מהראשון בחודש שעבר ועד העשרים`, `docs/invoices ${c} 2026-10-01..2026-10-20`],
    [`חשבוניות של ${c} מהעשירי בחודש הזה`, `docs/invoices ${c} 2026-11-10..2026-11-18`],
    ["חשבוניות מ 5 בחודש שעבר עד 20", "docs/invoices 2026-10-05..2026-10-20"],
    ["חשבוניות בין 5 ל 20 בחודש שעבר", "docs/invoices 2026-10-05..2026-10-20"],
    ["חשבוניות מ 5 בחודש שעבר", "docs/invoices 2026-10-05..2026-11-18"],
    ["חשבוניות של 5 בחודש שעבר", "docs/invoices 2026-10-05..2026-10-05"],
    // a month by number stays that month
    ["חשבוניות של חודש 10", `docs/invoices ${OCT}`],
  ] as const) {
    assert.equal(rulesAlone(text), want, text);
  }
});

test("learned: a template gives only the period itself, so a word that changes the date never goes through one", () => {
  const template = { template: "חשבוניות מס {customer} מהראשון {period} ועד העשרים", report: "docs" as const, group: "invoices" as const, tab: null };
  assert.equal(matchTemplates("חשבוניות מס מעדני הצפון מהראשון השנה ועד העשרים", TODAY, [template], gaz), null);
  // and it isn't learned
  const said: HashIntent = { report: "docs", group: "invoices", from: "2026-01-01", to: TODAY, customer: c, item: null, query: null, tab: null, explanation: "" };
  assert.equal(learnTemplate(`חשבוניות מס ${c} מהראשון השנה ועד העשרים`, said, TODAY, gaz), null);
  assert.equal(learnTemplate(`חשבוניות ${c} של תחילת השנה`, said, TODAY, gaz), null);
  // a template with a plain period still works
  const plain = { template: "כחול חשבוניות {period} מהמחשב", report: "docs" as const, group: "invoices" as const, tab: null };
  assert.equal(matchTemplates("כחול חשבוניות בספטמבר מהמחשב", TODAY, [plain], gaz)?.intent.from, "2026-09-01");
});

test("learned: late is late delivery when an order or a shipment is named, and that has no report; it isn't the debts report", () => {
  for (const text of ["הזמנות באיחור", "משלוחים שמאחרים", "מי מאחר באספקה", "מי מאחר עם ההזמנה", `משלוחים באיחור של ${c}`, "הזמנות שמאחרות"]) {
    assert.equal(parseRequest(text, TODAY, gaz), null, text);
    assert.equal(refuseRequest(text, TODAY, gaz, true), NO_REPORT.late, text);
  }
  // late with money is still debts
  for (const [text, want] of [
    ["מי באיחור בתשלומים", "debts"],
    ["מי מאחר", "debts"],
    [`${c} באיחור`, `customer/debt ${c}`],
    ["חשבוניות באיחור", "debts"],
  ] as const) {
    assert.equal(rulesAlone(text), want, text);
  }
});

test("learned: suppliers have no report here; a purchase-order number is still a number", () => {
  for (const text of ["ספקים", "חשבוניות ספקים", "הזמנות רכש", "הזמנות רכש של החודש", "הזמנות לספקים"]) assert.equal(refuseRequest(text, TODAY, gaz, !parseRequest(text, TODAY, gaz)), NO_REPORT.supplier, text);
  assert.equal(rulesAlone("הזמנת רכש 88127"), "search 88127");
  assert.equal(refuseRequest(`מה נשאר לספק ל${c}`, TODAY, gaz, false) === NO_REPORT.supplier, false);
});

test("learned: more periods, each computed or sent on; never a different one", () => {
  for (const [text, want] of [
    // "מאתמול" הוא של אתמול, כמו "מהחודש שעבר"
    ["משלוחים מאתמול", "docs/notes 2026-11-17..2026-11-17"],
    ["משלוחים של אתמול", "docs/notes 2026-11-17..2026-11-17"],
    ["חשבוניות של שנה אחורה", "docs/invoices 2025-11-18..2026-11-18"],
    ["הזמנות שבוע אחורה", "docs/orders 2026-11-11..2026-11-18"],
    ["הזמנות 3 חודשים אחורה", "docs/orders 2026-08-20..2026-11-18"],
    ["הזמנות 30 יום אחרונים", "docs/orders 2026-10-19..2026-11-18"],
    [`כל ההזמנות של ${c} מהשנתיים האחרונות`, `docs/orders ${c} 2024-11-18..2026-11-18`],
    ["חשבוניות ספטמבר ואוקטובר", "docs/invoices 2026-09-01..2026-10-31"],
    ["חשבוניות בין ספטמבר לאוקטובר", "docs/invoices 2026-09-01..2026-10-31"],
    ["חשבוניות מספטמבר לאוקטובר", "docs/invoices 2026-09-01..2026-10-31"],
    ["חשבוניות דצמבר וינואר", "docs/invoices 2025-12-01..2026-01-31"],
  ] as const) {
    assert.equal(rulesAlone(text), want, text);
  }
  // next month isn't this month: a message from the date check, not a report
  for (const text of ["הזמנות של החודש הבא", "הזמנות של ינואר הבא", "הזמנות של השבוע הבא", "הזמנות של השנה הבאה"]) {
    assert.equal(parseRequest(text, TODAY, gaz)?.intent.report, "unclear", text);
  }
  // two periods: the AI's dates stay, the words alone don't pick one of them
  const said = (from: string, to: string): HashIntent => ({ report: "docs", group: "invoices", from, to, customer: null, item: null, query: null, tab: null, explanation: "" });
  const kept = vetAnswer(said("2026-10-01", TODAY), "חשבוניות של החודש והחודש שעבר", TODAY, gaz);
  assert.deepEqual([kept.from, kept.to], ["2026-10-01", TODAY]);
  assert.equal(parseRequest("חשבוניות של החודש והחודש שעבר", TODAY, gaz), null, "not a customer called 'החודש שעבר'");
  // a year or a period isn't a document number
  assert.notEqual(rulesAlone(`${c} 2025`), "search 2025");
  assert.notEqual(rulesAlone("BOX1234 החודש"), "search BOX1234");
  assert.equal(rulesAlone(`${c} 88127`), "search 88127");
  assert.equal(rulesAlone("חשבונית 88127 של החודש"), "search 88127");
});

test("learned: what isn't a report stays that way", () => {
  for (const text of [
    "דנה ביקשה שאשלח חשבונית 88127",
    `יוסי ביקש שאעדכן את החוב של ${c}`,
    "כמה מלאי יש מ BOX1234",
    `תוציא חשבונית ל${c}`,
    `תעדכן לי את המחיר של ${c}`,
    `תפתח הזמנה חדשה ל${c}`,
    `תוציא תעודת משלוח ל${c}`,
    "כמה מכרתי החודש",
    "כמה עמלה יש לי",
    "מי הלקוח הכי גדול",
    `מה הרווח על ${c}`,
    `מה המחזור של ${c}`,
    "יש הזמנות חדשות היום",
  ]) {
    const got = rulesAlone(text);
    assert.ok(got === "message" || got === "AI", `${text}: opened ${got}`);
  }
  // a name that starts like a new word stays a name
  assert.equal(parseRequest("חשבוניות של שער הנגב", TODAY, gaz)?.intent.customer, "שער הנגב");
  assert.equal(parseRequest("הזמנות של אלי כהן", TODAY, gaz)?.intent.customer, "אלי כהן");
  assert.equal(parseRequest("הזמנות של ועד הבית", TODAY, gaz)?.intent.customer, "ועד הבית");
});
