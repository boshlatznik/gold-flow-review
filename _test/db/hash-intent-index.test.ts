// אינדקס הדוחות המוכרים (בעלים 1.11.2026: "תבדוק 20 שאלות שסוכן שטח היה שואל בצורת דיבור חופשית - לגבי לקוח / פריט / או כל דוח
// אפשרי - תבדוק כל מיני סגנונות של שאלות לצורך אותה מטרה ותייצר כך את האינדקס הראשוני"; "להשתמש בכמה שפחות כח מחשוב וקרדיט AI").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { intentTarget, type HashIntent } from "@/lib/mes/rules/hash-intent";
import { DOCS_REPORT_CAP, isOpenDoc, shapeHashAnswer } from "@/lib/mes/rules/hash-query";
import { buildGazetteer, customerVariants, learnTemplate, localIntent, matchTemplates, matchingAccounts, parseRequest, plainSearch, quickAnswer, quickTarget, scanRequest, pickListed } from "@/lib/mes/rules/hash-intent-index";

/** יום רביעי באמצע החודש: היום, השבוע והחודש הם טווחים שונים */
const TODAY = "2026-11-18";
const KEY = "K1";

test("יתרה לאספקה of an item (owner 2.11: \"יתרה לאספקה DOT166067 - הזמנה אחרונה\") opens the balance report, with no AI; the balance of a customer stays money", () => {
  const list = buildGazetteer([
    { key: "501", name: "מאפיית הכרמל", city: "" },
    { key: "502", name: "קאפלי אספקה למספרות", city: "" },
  ]);
  for (const [said, item] of [
    ["יתרה לאספקה DOT166067 - הזמנה אחרונה", "DOT166067"],
    ["יתרה לאספקה DOT166067", "DOT166067"],
    ["יתרת אספקה של Dot166067", "Dot166067"],
    ["תן לי את היתרה לאספקה של BOX1640", "BOX1640"],
    ["כמה נשאר לספק מ BOX1640", "BOX1640"],
    ["כמה נשאר לספק BOX1640 בהזמנה האחרונה", "BOX1640"],
    ["מה נשאר לשלוח של BOX1640", "BOX1640"],
    ["כמה נשארו לאספקה ב-MY180127", "MY180127"],
    ["יתרה לאספקה 166067", "166067"],
    ["יתרה לאספקה מקט 166067", "166067"],
    ["יתרה לאספקה של 166067", "166067"],
    ["כמה יוצר וכמה סופק מ BOX1640", "BOX1640"],
    ["יוצר פחות סופק BOX1640", "BOX1640"],
    ["יתרה לאספקה דוט 166067", "DOT166067"],
    ["יתרה לאספקה די או טי 166067", "DOT166067"],
    ["כמה נשאר לספק מבלט 166067", "166067"],
  ] as const) {
    const answer = quickAnswer(said, TODAY, list);
    assert.ok(answer, said);
    assert.equal(answer.kind, "open", said);
    assert.deepEqual((answer as { target: Record<string, string> }).target, { v: "balance", item }, said);
    assert.match((answer as { explanation: string }).explanation, /יתרה לאספקה/, said);
  }
  // with a customer: that customer's last order
  assert.deepEqual(quickTarget("יתרה לאספקה BOX1640 של מאפיית הכרמל", TODAY, list)?.search, { v: "balance", item: "BOX1640", key: "501" });
  // no item: not a guess. The server asks the AI, and without a code it says what's missing
  assert.equal(parseRequest("יתרה לאספקה", TODAY, list), null);
  assert.equal(parseRequest("כמה נשאר לספק", TODAY, list), null);
  // an order's number opens that order, where the supply of each line shows
  assert.deepEqual(quickTarget("יתרה לאספקה של הזמנה 22392", TODAY, list)?.search, { v: "search", q: "22392", all: "1" });
  // a customer's balance is what he owes, as before
  assert.deepEqual(quickTarget("מה היתרה של מאפיית הכרמל", TODAY, list)?.search, { v: "customer", key: "501", tab: "debt" });
  assert.deepEqual(quickTarget("יתרת חוב של מאפיית הכרמל", TODAY, list)?.search, { v: "customer", key: "501", tab: "debt" });
  // "אספקה" alone is still the notes, and a customer with that word isn't taken for it
  assert.deepEqual(quickTarget("אספקות של החודש", TODAY, list)?.search, { v: "reports", group: "notes", from: "2026-11-01", to: TODAY });
  // a phrase learned from the AI keeps the item in its slot
  const learned = learnTemplate("בא לי לדעת כמה נותר עוד לסיפוק של BOX1640", { report: "balance", group: null, from: null, to: null, customer: null, item: "BOX1640", query: null, tab: null, explanation: "" }, TODAY, list);
  assert.ok(learned);
  const hit = matchTemplates("בא לי לדעת כמה נותר עוד לסיפוק של SLV180", TODAY, [learned], list);
  assert.deepEqual([hit?.intent.report, hit?.intent.item], ["balance", "SLV180"]);
});

type Goal = { goal: string; target: Record<string, string>; customer?: string; says: string[] };

const notes = (from: string, to: string) => ({ v: "reports", group: "notes", from, to });
const invoices = (from: string, to: string) => ({ v: "reports", group: "invoices", from, to });

/** 20 המטרות של סוכן שטח. כל אחת בכמה סגנונות דיבור — וכולן בלי AI */
const GOALS: Goal[] = [
  {
    goal: "1. כמה לקוח חייב",
    target: { v: "customer", key: KEY, tab: "debt" },
    customer: "מאפיית הכרמל",
    says: ["כמה חייב מאפיית הכרמל", "מה החוב של מאפיית הכרמל", "מאפיית הכרמל כמה הם חייבים לנו", "תראה לי יתרה של מאפיית הכרמל", "יש למאפיית הכרמל חוב?", "מאפיית הכרמל שילמו?", "תן לי בבקשה את יתרת החוב של הלקוח מאפיית הכרמל", "אהלן, תבדוק לי כמה מאפיית הכרמל חייבים"],
  },
  {
    goal: "2. מי בפיגור",
    target: { v: "debts" },
    says: ["מי בפיגור", "לקוחות בפיגור", "מי לא שילם", "מי חייב לנו כסף", "תן לי את כל החובות", "דוח חובות", "רשימת חייבים", "מי מהלקוחות שלי לא שילם"],
  },
  {
    goal: "3. הלקוחות שלי",
    target: { v: "customers" },
    says: ["הלקוחות שלי", "רשימת הלקוחות", "כל הלקוחות", "תראה לי את הלקוחות שלי", "מי הלקוחות שלי"],
  },
  {
    goal: "4. ההזמנות של לקוח",
    target: { v: "customer", key: KEY, tab: "orders" },
    customer: "אריזות הגליל",
    says: ["הזמנות של אריזות הגליל", "מה הזמינו אריזות הגליל", "תביא לי את ההזמנות של אריזות הגליל", "אריזות הגליל הזמנות", "ההזמנה האחרונה של אריזות הגליל", "מתי אריזות הגליל הזמינו לאחרונה", "הזמנות פתוחות של אריזות הגליל", "מה אריזות הגליל הזמינו"],
  },
  {
    goal: "5. ההזמנות של לקוח השנה",
    target: { v: "reports", group: "orders", from: "2026-01-01", to: TODAY, key: KEY },
    customer: "אריזות הגליל",
    says: ["הזמנות של אריזות הגליל השנה", "מה הזמינו אריזות הגליל השנה", "אריזות הגליל הזמינו השנה", "תביא הזמנות של אריזות הגליל מתחילת השנה"],
  },
  {
    goal: "6. מה לקוח קונה ובאיזה מחיר",
    target: { v: "customer", key: KEY, tab: "items" },
    customer: "מאפיית הכרמל",
    says: ["מה קונה מאפיית הכרמל", "מה מאפיית הכרמל קונים", "איזה מוצרים קונה מאפיית הכרמל", "פריטים של מאפיית הכרמל", "מחירים של מאפיית הכרמל", "מה המחיר האחרון של מאפיית הכרמל", "מה מכרנו למאפיית הכרמל"],
  },
  {
    goal: "7. מה סופק ללקוח",
    target: { v: "customer", key: KEY, tab: "notes" },
    customer: "מאפיית הכרמל",
    says: ["תעודות משלוח של מאפיית הכרמל", "מה שלחנו למאפיית הכרמל", "מאפיית הכרמל קיבלו את הסחורה?", "מה יצא למאפיית הכרמל", "תראה לי מה סופק למאפיית הכרמל", "המשלוח האחרון של מאפיית הכרמל", "מתי שלחנו למאפיית הכרמל"],
  },
  {
    goal: "8. תעודות משלוח של החודש שעבר",
    target: notes("2026-10-01", "2026-10-31"),
    says: ["כל תעודות המשלוח של החודש שעבר", "תעודות משלוח מהחודש שעבר", "ת.מ. של חודש שעבר", "משלוחים בחודש הקודם", "מה יצא בחודש שעבר", "אני חייב דוח משלוחים של חודש שעבר"],
  },
  {
    goal: "9. מה יצא היום",
    target: notes(TODAY, TODAY),
    says: ["מה יצא היום", "תעודות משלוח של היום", "משלוחים היום", "כמה משלוחים יצאו היום", "ת.מ היום"],
  },
  {
    goal: "10. תעודות משלוח של אוקטובר",
    target: notes("2026-10-01", "2026-10-31"),
    says: ["משלוחים של אוקטובר", "תעודות משלוח באוקטובר", "מה שלחנו באוקטובר", "תעודות משלוח 1.10.26 עד 31.10.26", "דוח תעודות משלוח מ 1.10.26 עד 31.10.26"],
  },
  {
    goal: "11. חשבוניות של לקוח בחודש שעבר",
    target: { ...invoices("2026-10-01", "2026-10-31"), key: KEY },
    customer: "מאפיית הכרמל",
    says: ["חשבוניות של מאפיית הכרמל מהחודש שעבר", "מאפיית הכרמל חשבוניות חודש שעבר", "איזה חשבוניות יצאו למאפיית הכרמל בחודש שעבר", "תן לי את החשבוניות של מאפיית הכרמל בחודש הקודם"],
  },
  {
    goal: "12. חשבוניות ברבעון האחרון",
    target: invoices("2026-08-01", "2026-10-31"),
    says: ["כל החשבוניות מהרבעון האחרון", "חשבוניות שלושת החודשים האחרונים", "חשבוניות 3 חודשים אחרונים", "תביא חשבוניות רבעון אחרון"],
  },
  {
    goal: "13. הזמנות שנכנסו השבוע",
    target: { v: "reports", group: "orders", from: "2026-11-15", to: TODAY },
    says: ["הזמנות של השבוע", "כמה הזמנות נכנסו השבוע", "מה הוזמן השבוע", "מי הזמין השבוע"],
  },
  {
    goal: "14. סטטוס הזמנה לפי המספר של הלקוח",
    target: { v: "search", q: "3310", all: "1" },
    says: ["מה הסטטוס של הזמנה PO-3310", "מה קורה עם PO-3310", "חפש PO-3310", "הזמנת לקוח PO-3310", "מספר הזמנה PO-3310", "איפה PO-3310", "מה המצב של הזמנה PO-3310"],
  },
  {
    goal: "15. תעודה לפי מספר",
    target: { v: "search", q: "245001", all: "1" },
    says: ["תעודת משלוח 245001", "ת.מ 245001", "תעודה 245001", "תראה לי תעודת משלוח מספר 245001", "איפה תעודה 245001", "חשבונית 245001", "245001"],
  },
  {
    goal: "16. כל ההזמנות של פריט",
    target: { v: "item", item: "BOX1640" },
    says: ["כל ההזמנות של BOX1640", "מי הזמין BOX1640", "BOX1640 הזמנות", "פריט BOX1640", "מק״ט BOX1640", "תן לי דוח על פריט BOX1640", "מי קנה BOX1640", "כמה עולה BOX1640"],
  },
  {
    goal: "17. החזרות השנה",
    target: { v: "reports", group: "returns", from: "2026-01-01", to: TODAY },
    says: ["החזרות השנה", "כמה החזרות היו השנה", "מי החזיר סחורה השנה", "תעודות החזרה מתחילת השנה"],
  },
  {
    goal: "18. זיכויים החודש",
    target: { v: "reports", group: "credits", from: "2026-11-01", to: TODAY },
    says: ["זיכויים של החודש", "חשבוניות זיכוי מהחודש", "אילו זיכויים נתנו החודש", "זיכויים"],
  },
  {
    goal: "19. הצעות מחיר החודש",
    target: { v: "reports", group: "quotes", from: "2026-11-01", to: TODAY },
    says: ["הצעות מחיר של החודש", "הצעות מחיר שיצאו החודש", "תביא הצעות מחיר מהחודש", "איזה הצעות מחיר נתנו החודש"],
  },
  {
    goal: "20. כרטיס לקוח לפי מספר",
    target: { v: "customer", key: "10611", tab: "orders" },
    customer: "10611",
    says: ["לקוח 10611", "כרטיס לקוח 10611", "תפתח לקוח 10611", "תן לי את הלקוח 10611"],
  },
];

const say = (i: HashIntent) => intentTarget(i, TODAY, i.customer ? (/^\d+$/.test(i.customer) ? i.customer : KEY) : null);

for (const g of GOALS) {
  test(`index, ${g.goal}: every way of asking opens the same report, without AI`, () => {
    for (const text of g.says) {
      const got = localIntent(text, TODAY);
      assert.ok(got, `"${text}" should not need AI`);
      assert.deepEqual((say(got) as { search: unknown }).search, g.target, `"${text}"`);
      if (g.customer) assert.ok(customerVariants(got.customer ?? "").includes(g.customer), `"${text}" → customer "${got.customer}"`);
      else assert.equal(got.customer, null, `"${text}" → customer "${got.customer}"`);
    }
  });
}

// בעלים 1.11: "בכל בדיקה אתה תבקש שמות של לקוחות אחרים" — כל סגנון דיבור, עם לקוחות שונים, גם כאלה שבשמם מילה מוכרת, תאריך, מספר או מילת יחס
const TRICKY_NAMES = ["נוגה מוצרים", "רימון אספקה", "טעם החודש", "סטטוס פרסום", "אל על", "דפוס 3000 - רמון", "מאי קוסמטיקה", "בית של אבא", "לירן", "Flexi Pack", "רותם תעשיות", "הזמנה מהירה"];
const accounts = TRICKY_NAMES.map((name, i) => ({ key: `C${i + 1}`, name: `${name} בע"מ`, city: "" }));
const gaz = buildGazetteer(accounts);

for (const g of GOALS.filter((x) => x.customer && !/^\d+$/.test(x.customer))) {
  test(`index with the customer list, ${g.goal}: every style × every customer opens that customer's report, without AI or the server`, () => {
    for (const text of g.says) {
      TRICKY_NAMES.forEach((name, i) => {
        const said = text.split(g.customer!).join(name);
        const got = quickAnswer(said, TODAY, gaz);
        assert.equal(got?.kind, "open", `"${said}"`);
        const target = (got as { target: Record<string, string> }).target;
        assert.deepEqual(target, { ...g.target, key: `C${i + 1}` }, `"${said}"`);
      });
    }
  });
}

test("index: the field-agent set, in many styles, each request with another customer — never a wrong report, and most without AI", () => {
  type Field = { goal: string; text: string; expect: { report: string; group?: string; from?: string; to?: string; customer?: string; item?: string; query?: string; tab?: string } };
  const field = JSON.parse(readFileSync("_test/db/hash-field-requests.json", "utf8")) as Field[];
  const said = "אריזות הגליל";
  let noAi = 0;
  field.forEach((c, n) => {
    const at = n % TRICKY_NAMES.length;
    const text = c.text.split(said).join(TRICKY_NAMES[at]!);
    const got = quickAnswer(text, TODAY, gaz);
    if (!got) return;
    noAi++;
    const e = c.expect;
    const key = e.customer === said ? `C${at + 1}` : e.customer;
    assert.notEqual(e.report, "unclear", `"${text}" must not open a report`);
    const want: Record<string, string> =
      e.report === "docs" ? { v: "reports", group: e.group!, from: e.from!, to: e.to!, ...(key ? { key } : {}) }
      : e.report === "customer" ? { v: "customer", key: key!, tab: e.tab! }
      : e.report === "item" ? { v: "item", item: e.item! }
      : e.report === "search" ? { v: "search", q: e.query!, all: "1" }
      : { v: e.report };
    if (got.kind === "choose") return assert.ok(got.choices.some((a) => a.key === key), `"${text}"`);
    const lower = (o: Record<string, string>) => JSON.stringify(Object.entries(o).sort().map(([k, v]) => [k, v.toLowerCase()]));
    assert.equal(lower(got.target), lower(want), `"${text}"`);
  });
  assert.ok(noAi >= field.length * 0.85, `only ${noAi} of ${field.length} without AI`);
});

test("index with the customer list: a word that happens to be in a name isn't a customer without a sign that it is", () => {
  const list = buildGazetteer([
    { key: "1", name: "זמן הדפוס", city: "" },
    { key: "2", name: "טוב טעם", city: "" },
    { key: "3", name: 'נשלחו בע"מ', city: "" },
    { key: "4", name: "לקוחות שונים", city: "" },
    { key: "5", name: "ערב הקיץ", city: "" },
    { key: "6", name: "אריזות צפון", city: "" },
    { key: "7", name: "אריזות דרום", city: "" },
  ]);
  assert.deepEqual(quickTarget("מי לא שילם בזמן", TODAY, list)?.search, { v: "debts" }, "'בזמן' is not 'זמן הדפוס'");
  assert.equal(localIntent("הזמנות בדפוס", TODAY, list)?.customer, "בדפוס", "ב before one word: not a customer from the list");
  assert.deepEqual(quickTarget("טוב דוח חובות", TODAY, list)?.search, { v: "debts" });
  assert.deepEqual(quickTarget("ערב טוב דוח חובות", TODAY, list)?.search, { v: "debts" });
  assert.deepEqual(quickTarget("כמה חייב לקוחות", TODAY, list)?.search, { v: "debts" }, "part of a name that's a known word");
  assert.deepEqual(quickTarget("כמה חייב נשלחו", TODAY, list)?.search, { v: "customer", key: "3", tab: "debt" }, "the whole name");
  assert.deepEqual(quickTarget("הזמנות של ערב", TODAY, list)?.search, { v: "customer", key: "5", tab: "orders" }, "after 'של' it's a customer");
  const several = quickAnswer("כמה חייב אריזות", TODAY, list);
  assert.equal(several?.kind, "choose");
  assert.deepEqual(several?.kind === "choose" && several.choices.map((c) => c.key), ["6", "7"]);
  assert.deepEqual(quickTarget("כמה חייב אריזות צפון", TODAY, list)?.search, { v: "customer", key: "6", tab: "debt" });
  // the exact name, and another that starts the same: one tap, not a wrong customer opened silently
  const twins = buildGazetteer([{ key: "1", name: "שחף סוכנויות", city: "" }, { key: "2", name: "שחף סוכנויות צפון", city: "" }]);
  const both = quickAnswer("כמה חייב שחף סוכנויות", TODAY, twins);
  assert.deepEqual(both?.kind === "choose" && both.choices.map((c) => c.key), ["1", "2"]);
  assert.deepEqual(quickTarget("כמה חייב שחף סוכנויות צפון", TODAY, twins)?.search, { v: "customer", key: "2", tab: "debt" });
  // an unexplained word next to a known name: not a guess
  assert.equal(parseRequest("הזמנות של אריזות צפון שבוטלו אתמול בערב", TODAY, list), null);
});

test("index: a typo in a known word is still that word; the customer list comes first", () => {
  for (const [text, target] of [
    ["חשבונת 52006", { v: "search", q: "52006", all: "1" }],
    ["מבלת 3310", { v: "search", q: "3310", all: "1" }],
    ["דוח פיגרוים", { v: "debts" }],
    ["רשימת לקוחוץ", { v: "customers" }],
    ["כל ההזמנוצ של box4410", { v: "item", item: "box4410" }],
    ["חשבונייות החודש", { v: "reports", group: "invoices", from: "2026-11-01", to: TODAY }],
    ["הזמנוץ של לקוח 10611", { v: "customer", key: "10611", tab: "orders" }],
  ] as const) {
    assert.deepEqual(quickTarget(text, TODAY)?.search, target, text);
  }
  assert.equal(localIntent("כמה חיב לנו רותם תעשיות", TODAY)?.customer, "רותם תעשיות");
});

test("index: a year is a period next to documents in the plural, a number otherwise", () => {
  assert.deepEqual(quickTarget("החזרות מתחילת 2026 עד היום", TODAY)?.search, { v: "reports", group: "returns", from: "2026-01-01", to: TODAY });
  assert.deepEqual(quickTarget("הזמנות 2025", TODAY)?.search, { v: "reports", group: "orders", from: "2025-01-01", to: "2025-12-31" });
  assert.deepEqual(quickTarget("הזמנה 2025", TODAY)?.search, { v: "search", q: "2025", all: "1" });
  assert.deepEqual(quickTarget("חשבוניות מחודש ינואר עד חודש מרץ", TODAY)?.search, { v: "reports", group: "invoices", from: "2026-01-01", to: "2026-03-31" });
});

test("index: a word that changes a period is not ignored — computed when we can, otherwise the AI decides", () => {
  assert.deepEqual(quickTarget("הזמנות מתחילת ספטמבר", TODAY)?.search, { v: "reports", group: "orders", from: "2026-09-01", to: TODAY });
  assert.deepEqual(quickTarget("חשבוניות מאז ינואר", TODAY)?.search, { v: "reports", group: "invoices", from: "2026-01-01", to: TODAY });
  assert.deepEqual(quickTarget("תעודות משלוח החל מאוקטובר", TODAY)?.search, notes("2026-10-01", TODAY));
  assert.deepEqual(quickTarget("הזמנות מאז 2025", TODAY)?.search, { v: "reports", group: "orders", from: "2025-01-01", to: TODAY });
  for (const text of ["הזמנות עד אוקטובר", "הזמנות לפני ינואר", "הזמנות אחרי ינואר", "הזמנות עד 2025", "חשבוניות לפני החודש שעבר"]) assert.equal(localIntent(text, TODAY), null, text);
});

test("index: a month in numbers next to documents is a period; alone or with 'מספר' it's a number", () => {
  assert.deepEqual(quickTarget("חשבוניות 10/26", TODAY)?.search, invoices("2026-10-01", "2026-10-31"));
  assert.deepEqual(quickTarget("תעודות משלוח 09/2026", TODAY)?.search, notes("2026-09-01", "2026-09-30"));
  assert.deepEqual(quickTarget("חשבונית מספר 10/26", TODAY)?.search, { v: "search", q: "10/26", all: "1" });
  assert.deepEqual(quickTarget("10/26", TODAY)?.search, { v: "search", q: "10/26", all: "1" });
  assert.deepEqual(quickTarget("הזמנה 26/00012", TODAY)?.search, { v: "search", q: "26/00012", all: "1" }, "an internal order");
  assert.deepEqual(quickTarget("הזמנה 245353/2", TODAY)?.search, { v: "search", q: "245353/2", all: "1" }, "a pallet");
});

test("index: a number after 'של' is a customer only if it's on the list; a document otherwise; without the list the server decides", () => {
  const list = buildGazetteer([{ key: "10611", name: "נייר דרום", city: "" }]);
  assert.deepEqual(quickTarget("הזמנות של 10611", TODAY, list)?.search, { v: "customer", key: "10611", tab: "orders" });
  assert.deepEqual(quickTarget("חשבונית של 52006", TODAY, list)?.search, { v: "search", q: "52006", all: "1" });
  assert.deepEqual(quickTarget("תעודת משלוח של 245001", TODAY, list)?.search, { v: "search", q: "245001", all: "1" });
  assert.equal(quickTarget("חשבונית של 52006", TODAY), null);
  assert.deepEqual(quickTarget("לקוח 99999", TODAY, list)?.search, { v: "customer", key: "99999", tab: "orders" }, "said outright");
  assert.deepEqual(quickTarget("חוב של 99999", TODAY, list)?.search, { v: "customer", key: "99999", tab: "debt" }, "a debt is of a customer");
});

test("index: open orders are not this month's orders — a year back, only the open ones; with a customer the card shows the status", () => {
  const openReport = { v: "reports", group: "orders", from: "2025-11-18", to: TODAY, open: "1" };
  for (const text of ["הזמנות פתוחות", "כל ההזמנות הפתוחות", "מה פתוח", "מה יש פתוח", "דוח הזמנות פתוחות", "איזה הזמנות פתוחות יש"]) assert.deepEqual(quickTarget(text, TODAY)?.search, openReport, text);
  assert.deepEqual(quickTarget("הזמנות פתוחות החודש", TODAY)?.search, { ...openReport, from: "2026-11-01" });
  const list = buildGazetteer([{ key: "7", name: "נייר דרום", city: "" }]);
  assert.deepEqual(quickTarget("הזמנות פתוחות של נייר דרום", TODAY, list)?.search, { v: "customer", key: "7", tab: "orders" });
  assert.deepEqual(quickTarget("מה פתוח לנייר דרום", TODAY, list)?.search, { v: "customer", key: "7", tab: "orders" });
  assert.deepEqual(quickTarget("הזמנות פתוחות של נייר דרום החודש", TODAY, list)?.search, { v: "reports", group: "orders", from: "2026-11-01", to: TODAY, key: "7", open: "1" });
  assert.equal(localIntent("תעודות פתוחות", TODAY), null);
  assert.deepEqual(localIntent("חשבוניות פתוחות", TODAY)?.report, "debts");
  assert.ok(isOpenDoc({ state: { label: "פתוחה", tone: "open" } }) && isOpenDoc({ state: { label: "סופקה חלקית", tone: "partial" } }));
  assert.ok(!isOpenDoc({ state: { label: "סופקה", tone: "ok" } }) && !isOpenDoc({ state: null }));
});

test("index: a request to create a document isn't a report; a report without the period the request asked for isn't opened", () => {
  const list = buildGazetteer([{ key: "7", name: "נייר דרום", city: "" }]);
  for (const text of [
    "תוציא חשבונית לנייר דרום",
    "תוציא לי תעודת משלוח לנייר דרום",
    "תפתח הזמנה לנייר דרום",
    "תכין הצעת מחיר לנייר דרום",
    "תעשה לי חשבונית",
    "אני רוצה להזמין BOX1640",
    "לחייב את נייר דרום",
    "תזכה את נייר דרום",
    "כמה נייר דרום חייב מהחודש שעבר",
    "חובות של החודש שעבר",
    "לקוחות של החודש",
    "לקוח נייר דרום החודש",
    "מי שילם החודש",
    "מי שילם",
  ]) assert.equal(quickAnswer(text, TODAY, list), null, text);
  // with a number it's an existing document; plural is a report
  assert.deepEqual(quickTarget("תפתח הזמנה 245001", TODAY, list)?.search, { v: "search", q: "245001", all: "1" });
  assert.deepEqual(quickTarget("תוציא לי חשבוניות של החודש", TODAY, list)?.search, invoices("2026-11-01", TODAY));
  // what a customer bought in a period: his orders in it
  assert.deepEqual(quickTarget("מה קנו נייר דרום השנה", TODAY, list)?.search, { v: "reports", group: "orders", from: "2026-01-01", to: TODAY, key: "7" });
  assert.deepEqual(quickTarget("האם נייר דרום שילמו", TODAY, list)?.search, { v: "customer", key: "7", tab: "debt" });
  // a good word isn't a price
  assert.equal(quickAnswer("מעולה", TODAY, list), null);
  // a pause in speech
  assert.deepEqual(quickTarget("הזמנות של... נייר דרום", TODAY, list)?.search, { v: "customer", key: "7", tab: "orders" });
  assert.deepEqual(quickTarget("רגע... כמה נייר דרום חייבים…", TODAY, list)?.search, { v: "customer", key: "7", tab: "debt" });
  assert.deepEqual(quickTarget("ת.מ. 245001", TODAY, list)?.search, { v: "search", q: "245001", all: "1" }, "dots in ת.מ. stay");
});

test("index, dates: a date that doesn't exist, a period that hasn't started or has no data, and a date to start from", () => {
  assert.equal(scanRequest("הזמנות 40.10.26", TODAY).period, null);
  assert.equal(quickAnswer("הזמנות 40.10.26", TODAY), null, "not sent to the report");
  assert.equal(scanRequest("הזמנות 31.2.26", TODAY).period, null);
  for (const text of ["הזמנות בדצמבר 2026", "הזמנות 25.12.26", "הזמנות 2030"]) {
    const got = localIntent(text, TODAY)!;
    assert.deepEqual([got.report, got.from, got.to], ["unclear", null, null], text);
    assert.match(got.explanation, /עוד לא התחילה/);
    assert.deepEqual(intentTarget(got, TODAY, null), { message: "התקופה הזאת עוד לא התחילה" });
  }
  assert.match(localIntent("הזמנות 2015", TODAY)!.explanation, /לפני 2020/);
  assert.deepEqual(quickTarget("הזמנות בנובמבר 2026", TODAY)?.search, { v: "reports", group: "orders", from: "2026-11-01", to: TODAY }, "a month that started: until today");
  for (const text of ["תעודות מ 1.9.26", "תעודות מ1.9.26", "תעודות מתאריך 1.9.26", "תעודות החל מ 1.9.26", "תעודות מאז 1.9.26"]) assert.deepEqual(quickTarget(text, TODAY)?.search, notes("2026-09-01", TODAY), text);
  for (const text of ["תעודות ב 1.9.26", "תעודות 1.9.26", "תעודות של 1.9.26"]) assert.deepEqual(quickTarget(text, TODAY)?.search, notes("2026-09-01", "2026-09-01"), text);
});

test("index: 'job 245001' is a job number, and notes of an item aren't the item's orders", () => {
  assert.deepEqual(quickTarget("job 245001", TODAY)?.search, { v: "search", q: "245001", all: "1" });
  assert.equal(localIntent("תעודות משלוח של פריט SLV180", TODAY), null);
  assert.deepEqual(quickTarget("הזמנות של פריט SLV180", TODAY)?.search, { v: "item", item: "SLV180" });
});

test("index: an English document word keeps its number; a code said in two parts is joined", () => {
  assert.deepEqual(quickTarget("invoice 52006", TODAY)?.search, { v: "search", q: "52006", all: "1" });
  assert.deepEqual(quickTarget("Order 52006", TODAY)?.search, { v: "search", q: "52006", all: "1" });
  assert.deepEqual(quickTarget("box 1640 מי הזמין", TODAY)?.search, { v: "item", item: "BOX1640" });
});

test("templates: the list's customer is used only when it's all the slot caught — never a customer found inside other words", () => {
  const list = buildGazetteer([
    { key: "1", name: "אמיר קרטון", city: "" },
    { key: "2", name: "דפוס הצפון", city: "" },
    { key: "3", name: "דפוס הדרום", city: "" },
    { key: "4", name: "נייר דרום", city: "" },
  ]);
  const t = [{ template: "ההזמנות {customer}", report: "customer" as const, group: null, tab: "orders" as const }];
  // a part of a name next to a number or inside words: not that customer
  const box = matchTemplates("כל ההזמנות של קרטון 1640", TODAY, t, list)!;
  assert.deepEqual([box.intent.customer, box.accounts], ["קרטון 1640", null]);
  const words = matchTemplates("ההזמנות של דפוס חדש ברחוב הרצל", TODAY, t, list)!;
  assert.equal(words.accounts, null);
  const old = matchTemplates("ההזמנות הישנות של נייר דרום", TODAY, t, list)!;
  assert.equal(old.accounts, null);
  // exactly a customer
  const exact = matchTemplates("ההזמנות של נייר דרום", TODAY, t, list)!;
  assert.deepEqual(exact.accounts?.map((a) => a.key), ["4"]);
  // and the parser doesn't drop the word either
  assert.equal(parseRequest("כל ההזמנות של קרטון 1640", TODAY, list), null);
  assert.deepEqual(parseRequest("חשבונית 90312 של נייר דרום", TODAY, list)?.intent.query, "90312", "the whole name and a document number: the number");
});

test("the date report says when it hit the agent's limit, so open orders aren't silently missing", () => {
  const row = (i: number) => ({ id: i, type: 6, number: i, date: "2026-10-01", accountKey: "1", accountName: "לקוח", total: 1, net: 1 });
  const params = { kind: "docs" as const, group: "orders" as const, from: "2026-01-01", to: "2026-10-31", key: "" };
  const few = shapeHashAnswer(params, { docs: [row(1)], lines: [] }, TODAY) as { capped: boolean };
  assert.equal(few.capped, false);
  const many = shapeHashAnswer(params, { docs: Array.from({ length: DOCS_REPORT_CAP.docs }, (_, i) => row(i + 1)), lines: [] }, TODAY) as { capped: boolean };
  assert.equal(many.capped, true);
  const lines = Array.from({ length: DOCS_REPORT_CAP.lines }, (_, i) => ({ docId: 1, id: i + 1, itemKey: "A", qty: 1 }));
  assert.equal((shapeHashAnswer(params, { docs: [row(1)], lines }, TODAY) as { capped: boolean }).capped, true);
});

test("index: a word that isn't explained doesn't vanish", () => {
  const list = buildGazetteer([{ key: "7", name: "נייר דרום", city: "" }, { key: "8", name: "אורן דפוס", city: "" }]);
  // not a customer: "customers of a field agent" has no report here
  assert.equal(localIntent("הלקוחות של אורן", TODAY), null);
  assert.equal(quickAnswer("הלקוחות של אורן", TODAY, list), null);
  // an unknown verb isn't dropped: "credit this invoice" must not open a search
  for (const text of ["תזכה לי את החשבונית 52006", "תדפיס לי את החשבונית 52006"]) assert.equal(quickAnswer(text, TODAY, list), null, text);
  // a clitic doesn't lead into a linking word
  assert.equal(quickAnswer("חשבוניות מאז", TODAY, list), null);
  // one document, of what?
  for (const text of ["מה עם המשלוח", "המשלוח", "הזמנה", "תעודת משלוח", "חשבונית"]) assert.equal(quickAnswer(text, TODAY, list), null, text);
  assert.deepEqual(quickTarget("מה עם המשלוחים", TODAY, list)?.search, notes("2026-11-01", TODAY), "many: this month");
});

test("index: an opening verb that isn't on the list is not the customer; a verb that changes or sends goes to the AI", () => {
  assert.equal(localIntent("תוציא לי הזמנות של אריזות הגליל", TODAY)?.customer, "אריזות הגליל");
  assert.deepEqual(quickTarget("תשלוף לי דוח חובות", TODAY)?.search, { v: "debts" });
  assert.deepEqual(quickTarget("תזרוק לי את כל החשבוניות של החודש שעבר", TODAY)?.search, invoices("2026-10-01", "2026-10-31"));
  assert.deepEqual(quickTarget("היי תכין לי את כל התעודות של היום", TODAY)?.search, notes(TODAY, TODAY));
  for (const text of ["תעדכן מחיר של BOX1640", "תמחק את ההזמנה של אריזות הגליל", "תמחק לי את ההזמנה של אריזות הגליל", "תשלח חשבונית לאריזות הגליל", "תפתח הזמנה חדשה לאריזות הגליל", "תבטל תעודה 245001", "צריך לעדכן את הלקוח 10611"]) {
    assert.equal(localIntent(text, TODAY), null, text);
  }
});

test("index: a customer's name stays whole — a preposition or a number inside it isn't cut, and a code next to words is a name", () => {
  for (const [text, customer] of [
    ["הזמנות של אל על", "אל על"],
    ["הזמנות של אל גל", "אל גל"],
    ["כמה חייב אל על", "אל על"],
    ["הזמנות של דפוס 3000 - רמון", "דפוס 3000 - רמון"],
    ["מה קונה דפוס 3000", "דפוס 3000"],
    ["הזמנות של דפוס A4", "דפוס A4"],
    ["חוב של בית של אבא", "בית של אבא"],
  ] as const) {
    assert.equal(localIntent(text, TODAY)?.customer, customer, text);
    assert.equal(quickTarget(text, TODAY), null, `${text}: a name is checked on the server`);
  }
  assert.equal(localIntent("הזמנות של אל טוב", TODAY), null, "not on the list, and its last word is a known one: not without the name");
  assert.equal(localIntent("הזמנות של אל טוב", TODAY, buildGazetteer([{ key: "9", name: "אל טוב", city: "" }]))?.customer, "אל טוב");
  assert.deepEqual(customerVariants("על אריזות הגליל"), ["על אריזות הגליל", "אריזות הגליל"]);
  assert.deepEqual(customerVariants("אל על"), ["אל על", "על"]);
  assert.deepEqual(localIntent("תן לי דוח על פריט BOX1640", TODAY)?.item, "BOX1640", "not a customer named 'על'");
});

test("index: a name, a code or a number alone goes to search, which finds a customer, a document, a customer order or an item", () => {
  for (const [text, q] of [
    ["BOX1640", "BOX1640"],
    ["26/00012", "26/00012"],
    ["פקע 245001", "245001"],
    ["מבלט DGLW6583", "DGLW6583"],
  ] as const) {
    assert.deepEqual(quickTarget(text, TODAY)?.search, { v: "search", q, all: "1" }, text);
  }
  // words alone are checked on the server: search only if it's a customer, otherwise the AI decides
  for (const text of ["מאפיית הכרמל", "בדיחה טובה", "ספר לי בדיחה", "דנה מייל 6.10", "מה יש בחיפה 12345", "קרטון 1640"]) {
    const got = localIntent(text, TODAY)!;
    assert.ok(plainSearch(got), text);
    assert.equal(quickTarget(text, TODAY), null, text);
  }
});

test("index: everyday words are not customers, even when a customer's name starts with them", () => {
  const accounts = [
    { key: "1", name: "שמעון לוי" },
    { key: "2", name: "אחים כהן" },
    { key: "3", name: 'מאפיית הכרמל בע"מ' },
    { key: "4", name: "נוגה מוצרים" },
    { key: "5", name: "דפוס 3000 - רמון" },
    { key: "6", name: "AL AHLIA BOXES" },
  ];
  const keys = (said: string) => matchingAccounts(said, accounts).map((a) => a.key);
  assert.deepEqual(keys("שמע"), [], "not part of a word");
  assert.deepEqual(keys("אחי"), []);
  assert.deepEqual(keys("שמעון"), ["1"]);
  assert.deepEqual(keys("כרמל"), ["3"], "after ה");
  assert.deepEqual(keys("מאפיית הכרמל"), ["3"]);
  assert.deepEqual(keys("אפיית הכרמל"), [], "not the middle of a word");
  assert.deepEqual(keys("נוגה"), ["4"]);
  assert.deepEqual(keys("דפוס 3000 - רמון"), ["5"], "with the dash");
  assert.deepEqual(keys("box"), [], "short, not whole");
  assert.deepEqual(keys("boxes"), ["6"]);
  for (const text of ["שמע דוח חובות", "אחי דוח חובות", "טוב דוח חובות", "נו דוח חובות", "אה דוח חובות"]) assert.deepEqual(quickTarget(text, TODAY)?.search, { v: "debts" }, text);
  assert.equal(localIntent("מה קונה דן", TODAY), null, "a short name: the AI says if it's a customer");
});

test("index: after 'של' comes the name — a known word inside it doesn't take over the report", () => {
  for (const [text, tab, customer] of [
    ["הזמנות של נוגה מוצרים", "orders", "נוגה מוצרים"],
    ["הזמנות של רימון אספקה", "orders", "רימון אספקה"],
    ["החוב של פריט מיוחד", "debt", "פריט מיוחד"],
    ["המוצרים של נוגה מוצרים", "items", "נוגה מוצרים"],
  ] as const) {
    const got = localIntent(text, TODAY);
    assert.deepEqual([got?.tab, got?.customer], [tab, customer], text);
  }
  assert.equal(localIntent("כמה חייב סטטוס פרסום", TODAY)?.customer, "סטטוס פרסום", "a customer, not the word 'status'");
  assert.equal(localIntent("מה הסטטוס של PO-3310", TODAY, gaz)?.query, "3310", "the word 'status' with a number");
  for (const text of ["הזמנות מבוטלות של אריזות הגליל", "רימון אספקה הזמנות", "נוגה מוצרים הזמנות", "פקעות של אריזות הגליל"]) assert.equal(localIntent(text, TODAY), null, text);
  assert.deepEqual(localIntent("תעודות משלוח של לקוח 10611", TODAY)?.customer, "10611");
  assert.deepEqual(localIntent("הזמנות של לקוחות", TODAY)?.group, "orders");
});

test("index: speech splits a code — it's put back together", () => {
  assert.deepEqual(quickTarget("box 1640 מי הזמין", TODAY)?.search, { v: "item", item: "BOX1640" });
  assert.deepEqual(quickTarget("פריט dglw 6583", TODAY)?.search, { v: "item", item: "DGLW6583" });
  assert.deepEqual(quickTarget("PO-3310", TODAY)?.search, { v: "search", q: "3310", all: "1" }, "a customer's PO: Hashavshevet keeps the digits");
});

test("index: what a report can't answer, or words the rules don't understand, go to the AI instead of a guess", () => {
  for (const text of [
    "מה המצב עם הלקוחות הגדולים",
    "כמה מכרנו החודש",
    "למה אריזות הגליל לא קיבלו תשובה",
    "איזה לקוח הכי גדול",
    "מה מזג האוויר מחר",
    "אריזות הגליל מה איתם",
    "תסכם לי בבקשה את כל מה שקרה מול הלקוח הזה בפגישה האחרונה שהייתה לנו בשבוע שעבר במפעל",
  ]) {
    assert.equal(localIntent(text, TODAY), null, text);
    assert.equal(quickTarget(text, TODAY), null, text);
  }
});

test("index: periods — every phrase is a range, computed here", () => {
  const range = (text: string) => {
    const p = scanRequest(text, TODAY).period;
    return p ? [p.from, p.to] : null;
  };
  assert.deepEqual(range("הזמנות היום"), [TODAY, TODAY]);
  assert.deepEqual(range("הזמנות אתמול"), ["2026-11-17", "2026-11-17"]);
  assert.deepEqual(range("הזמנות השבוע"), ["2026-11-15", TODAY], "from Sunday");
  assert.deepEqual(range("הזמנות שבוע שעבר"), ["2026-11-08", "2026-11-14"]);
  assert.deepEqual(range("הזמנות בשבוע האחרון"), ["2026-11-11", TODAY]);
  assert.deepEqual(range("הזמנות החודש"), ["2026-11-01", TODAY]);
  assert.deepEqual(range("הזמנות בחודש שעבר"), ["2026-10-01", "2026-10-31"]);
  assert.deepEqual(range("הזמנות בחודש האחרון"), ["2026-10-19", TODAY]);
  assert.deepEqual(range("הזמנות השנה"), ["2026-01-01", TODAY]);
  assert.deepEqual(range("הזמנות בשנה שעברה"), ["2025-01-01", "2025-12-31"]);
  assert.deepEqual(range("הזמנות שנת 2024"), ["2024-01-01", "2024-12-31"]);
  assert.deepEqual(range("הזמנות חצי שנה אחרונה"), ["2026-05-01", "2026-10-31"]);
  assert.deepEqual(range("הזמנות חודשיים אחרונים"), ["2026-09-01", "2026-10-31"]);
  assert.deepEqual(range("הזמנות 30 ימים אחרונים"), ["2026-10-19", TODAY]);
  assert.deepEqual(range("הזמנות בפברואר"), ["2026-02-01", "2026-02-28"], "the last February");
  assert.deepEqual(range("הזמנות בדצמבר"), ["2025-12-01", "2025-12-31"], "December hasn't come yet this year");
  assert.deepEqual(range("הזמנות באוקטובר 2025"), ["2025-10-01", "2025-10-31"]);
  assert.deepEqual(range("הזמנות מינואר עד מרץ"), ["2026-01-01", "2026-03-31"]);
  assert.deepEqual(range("הזמנות מאוגוסט עד היום"), ["2026-08-01", TODAY]);
  assert.deepEqual(range("הזמנות 6.10.26"), ["2026-10-06", "2026-10-06"]);
  assert.deepEqual(range("הזמנות בין 1.10 ל 15.10"), ["2026-10-01", "2026-10-15"]);
  assert.equal(range("דנה מייל 6.10"), null, "6.10 alone is part of a customer's PO");
  assert.equal(range("26/00012"), null, "an internal order number");
  assert.equal(localIntent("הזמנות של מאי קוסמטיקה", TODAY)?.customer, "מאי קוסמטיקה", "a month at the start of a customer's name");
  assert.equal(scanRequest("הזמנות של מאי קוסמטיקה", TODAY).period, null);
  assert.equal(localIntent("הזמנות מאי קוסמטיקה", TODAY), null, "without 'של': the AI decides");
});

test("index: 'I must' is not a debt, an invoice that went out is an invoice, and a customer's PO number is not an item", () => {
  assert.equal(localIntent("אני חייב את ההזמנות של אריזות הגליל", TODAY)?.tab, "orders");
  assert.equal(localIntent("חשבוניות שיצאו החודש", TODAY)?.group, "invoices");
  assert.deepEqual(localIntent("תעודות החזרה של החודש", TODAY)?.group, "returns");
  assert.deepEqual(localIntent("הזמנה PO-3310", TODAY)?.report, "search");
  assert.deepEqual(localIntent("הזמנת לקוח 4500123456", TODAY)?.query, "4500123456");
  assert.deepEqual(localIntent("חוב 10611", TODAY)?.customer, "10611", "a debt is always of a customer");
});

test("index: reports that need no customer by name open in the browser; a customer by name needs the server", () => {
  assert.deepEqual(quickTarget("מי בפיגור", TODAY)?.search, { v: "debts" });
  assert.deepEqual(quickTarget("כל ההזמנות של BOX1640", TODAY)?.search, { v: "item", item: "BOX1640" });
  assert.deepEqual(quickTarget("לקוח 10611", TODAY)?.search, { v: "customer", key: "10611", tab: "orders" });
  assert.deepEqual(quickTarget("הזמנות של לקוח 10611 החודש", TODAY)?.search, { v: "reports", group: "orders", from: "2026-11-01", to: TODAY, key: "10611" });
  assert.equal(quickTarget("כמה חייב מאפיית הכרמל", TODAY), null);
  assert.equal(quickTarget("הזמנות של אריזות הגליל השנה", TODAY), null);
});

test("index: the customer as said, and without a preposition; a short word keeps its letter", () => {
  assert.deepEqual(customerVariants("למאפיית הכרמל"), ["למאפיית הכרמל", "מאפיית הכרמל"]);
  assert.deepEqual(customerVariants("לירן"), ["לירן", "ירן"]);
  assert.deepEqual(customerVariants("בית"), ["בית"]);
  assert.deepEqual(customerVariants("אריזות הגליל"), ["אריזות הגליל"]);
});

const intent = (o: Partial<HashIntent>): HashIntent => ({ report: "unclear", group: null, from: null, to: null, customer: null, item: null, query: null, tab: null, explanation: "", ...o });

test("learning: an AI answer becomes a template with variables, and another customer or period needs no AI", () => {
  const byCustomer = learnTemplate("מה פתוח אצל אריזות הגליל", intent({ report: "customer", customer: "אריזות הגליל", tab: "orders" }), TODAY)!;
  assert.deepEqual(byCustomer, { template: "מה פתוח {customer}", report: "customer", group: null, tab: "orders" });
  const hit = matchTemplates("תביא לי מה פתוח אצל מאפיית הכרמל", TODAY, [byCustomer])!;
  assert.deepEqual([hit.intent.report, hit.intent.tab, hit.intent.customer], ["customer", "orders", "מאפיית הכרמל"]);
  assert.match(hit.intent.explanation, /מאפיית הכרמל/, "explained from this request, not from the one that taught it");
  assert.equal(matchTemplates("מה פתוח אצל מאפיית הכרמל החודש", TODAY, [byCustomer]), null, "a period is another shape");

  const sold = learnTemplate("כמה מכרנו החודש", intent({ report: "docs", group: "invoices", from: "2026-11-01", to: TODAY }), TODAY)!;
  assert.equal(sold.template, "כמה מכרנו {period}");
  const lastMonth = matchTemplates("כמה מכרנו בחודש שעבר", TODAY, [sold])!;
  assert.deepEqual([lastMonth.intent.group, lastMonth.intent.from, lastMonth.intent.to], ["invoices", "2026-10-01", "2026-10-31"]);

  const byItem = learnTemplate("מה הביקוש של BOX1640", intent({ report: "item", item: "BOX1640" }), TODAY)!;
  assert.equal(byItem.template, "מה הביקוש {item}");
  assert.equal(matchTemplates("מה הביקוש של GL-00012", TODAY, [byItem])!.intent.item, "GL-00012");

  const byKey = learnTemplate("מה פתוח אצל 10611", intent({ report: "customer", customer: "10611", tab: "orders" }), TODAY)!;
  assert.equal(byKey.template, "מה פתוח {customer}", "the same template as by name");
  assert.equal(matchTemplates("מה פתוח אצל 20700", TODAY, [byKey])!.intent.customer, "20700");
});

test("learning: never a customer's name in a template; nothing learned from an answer it can't repeat", () => {
  const stored = learnTemplate("מה פתוח למאפיית הכרמל", intent({ report: "customer", customer: "מאפיית הכרמל", tab: "orders" }), TODAY)!;
  assert.doesNotMatch(stored.template, /מאפיית|הכרמל/);
  // a customer with a number in the name is one slot
  const withNumber = learnTemplate("מה פתוח אצל דפוס 3000 בעיר", intent({ report: "customer", customer: "דפוס 3000 בעיר", tab: "orders" }), TODAY)!;
  assert.equal(withNumber.template, "מה פתוח {customer}");

  assert.equal(learnTemplate("מה מזג האוויר", intent({ report: "unclear" }), TODAY), null, "not understood: the AI gets another chance");
  assert.equal(learnTemplate("מה פתוח אצל אריזות הגליל", intent({ report: "customer", customer: "אריזות גליל בעמ", tab: "orders" }), TODAY), null, "the AI corrected the name: it isn't a slot");
  assert.equal(learnTemplate("כמה מכרנו בעונה הזאת", intent({ report: "docs", group: "invoices", from: "2026-06-01", to: TODAY }), TODAY), null, "dates the words don't give");
  assert.equal(learnTemplate("הזמנות מינואר עד מרץ ועד יוני", intent({ report: "docs", group: "orders", from: "2026-01-01", to: "2026-06-30" }), TODAY), null, "dates other than what's computed from the words");
  assert.equal(learnTemplate("מה אריזות הגליל", intent({ report: "customer", customer: "אריזות הגליל", tab: "orders" }), TODAY), null, "'מה {customer}' would catch every sentence");
  assert.equal(learnTemplate("אריזות הגליל החודש", intent({ report: "docs", customer: "אריזות הגליל", group: "orders", from: "2026-11-01", to: TODAY }), TODAY), null, "only variables");
});

test("several accounts match and only one orders lately: that one (owner 1.11 'תציג לקוח פעיל - שים לב שרק אחד מהם מזמין לאחרונה'); two active, or nobody active, still ask", () => {
  const day = (daysAgo: number) => new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
  const a = (key: string, name: string, last: string | null) => ({ key, name, city: "", last });
  assert.deepEqual(pickListed([a("1", "לקוח ל תעשיות", day(30)), a("2", "לקוח ל גרביים (לא פעיל)", null), a("3", "לקוח ל סנטוני (לא פעיל)", day(900))]), { key: "1" });
  assert.ok("choices" in pickListed([a("1", "כהן אריזות", day(30)), a("2", "כהן שיווק", day(60))]), "two active");
  assert.ok("choices" in pickListed([a("1", "קראון תל אביב", day(2000)), a("2", "קראון חיפה", day(2100))]), "nobody active");
  assert.ok("choices" in pickListed([a("1", "כהן אריזות", day(30)), a("2", "כהן שיווק", day(500))]), "the other ordered not long ago");
  assert.deepEqual(pickListed([a("1", "לקוח יחיד", null)]), { key: "1" });
});

test("learning: the most specific template wins", () => {
  const all = [
    { template: "מה פתוח {customer}", report: "customer" as const, group: null, tab: "orders" as const },
    { template: "מה פתוח חוב {customer}", report: "customer" as const, group: null, tab: "debt" as const },
  ];
  assert.equal(matchTemplates("מה פתוח חוב אריזות הגליל", TODAY, all)!.intent.tab, "debt");
  assert.equal(matchTemplates("מה פתוח אריזות הגליל", TODAY, all)!.intent.tab, "orders");
  assert.equal(matchTemplates("משהו אחר לגמרי", TODAY, all), null);
});
