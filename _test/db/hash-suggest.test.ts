// /hash: השלמה אוטומטית ללקוח ולפריט (בעלים 23.11). הבאג: "דוח לפי תאריכים" עם שם לקוח בשדה המפתח החזיר 0 מסמכים.
// כאן: השם נפתר למפתח מתוך רשימת הלקוחות, שם שלא נפתר לא נשלח בכלל, והמפתח עובר לכל סוגי המסמכים (ת. משלוח, חשבוניות, הזמנות, החזרות, זיכויים)
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { DOC_GROUPS, REPORT_GROUPS, parseHashParams } from "@/lib/mes/rules/hash-query";
import {
  SUGGEST_DEBOUNCE_MS,
  SUGGEST_MAX,
  customerSuggestion,
  filterItems,
  itemSuggestion,
  norm,
  resolveCustomer,
  runListLoad,
  suggestCustomers,
  suggestItems,
} from "@/lib/mes/rules/hash-suggest";

const MEDICAL = { key: "30456", name: 'לקוח לג בע"מ', city: "חיפה" };
const accounts = [
  MEDICAL,
  { key: "30457", name: "מדיקל פארם בע״מ" },
  { key: "10001", name: "אבגד תעשיות" },
  { key: "A-77", name: "Acme Labs Ltd." },
  { key: "20001", name: "כפול שם" },
  { key: "20002", name: "כפול  שם" },
];

test("שם חלקי ('מדיקל') מוצא את אם.אי.אס., ומציג 'שם · מפתח'", () => {
  const found = suggestCustomers(accounts, "מדיקל");
  assert.ok(found.some((a) => a.key === MEDICAL.key));
  assert.equal(found.length, 2);
  assert.deepEqual(customerSuggestion(MEDICAL), { id: "30456", label: MEDICAL.name, sub: "30456" });
});

test("בלי הבדל באותיות ובפיסוק; גם מפתח (שלם או תחילת מפתח) וגם מילים בכל סדר", () => {
  assert.equal(suggestCustomers(accounts, "אם אי אס מדיקל")[0]?.key, "30456");
  // אותיות סופיות = רגילות: "אמ" (מ רגילה) מוצא "אם"
  assert.equal(suggestCustomers(accounts, "אמ.אי.אס")[0]?.key, "30456");
  assert.equal(suggestCustomers(accounts, "ACME labs")[0]?.key, "A-77");
  assert.equal(suggestCustomers(accounts, "acme-labs")[0]?.key, "A-77");
  assert.equal(suggestCustomers(accounts, "30456")[0]?.key, "30456");
  assert.equal(suggestCustomers(accounts, "3045").length, 2);
  assert.equal(suggestCustomers(accounts, "אלקטרוניק מדיקל")[0]?.key, "30456");
  assert.deepEqual(suggestCustomers(accounts, "   "), []);
  assert.equal(norm('אם.אי.אס. בע"מ'), "אמ אי אס בע מ");
});

test("אותיות סופיות ך ם ן ף ץ = כ מ נ פ צ: 'שלומ' מוצא 'שלום', ולהפך", () => {
  const list = [{ key: "5", name: "שלום תעשיות" }, { key: "6", name: "ציפוף ויקוץ" }];
  assert.equal(suggestCustomers(list, "שלומ")[0]?.key, "5");
  assert.equal(suggestCustomers(list, "שלום")[0]?.key, "5");
  assert.equal(suggestCustomers(list, "ציפופ")[0]?.key, "6");
  assert.equal(norm("ךםןףץ"), "כמנפצ");
  assert.equal(resolveCustomer(list, "שלומ תעשיות").ok, true);
});

test("סימני כיוון בלתי נראים (LRM/RLM, LRE..RLO, PDF, LRI..PDI) משמות שהועתקו מחשבשבת לא שוברים התאמה", () => {
  const marks = ["\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2066", "\u2067", "\u2068", "\u2069"];
  for (const m of marks) {
    assert.equal(norm(`${m}אם.אי.אס.${m} מדיקל${m}`), norm("אם.אי.אס. מדיקל"), m.charCodeAt(0).toString(16));
  }
  const dirty = { key: "9", name: "\u202bאם.אי.אס. מדיקל\u202c" };
  assert.equal(suggestCustomers([dirty], "\u200fמדיקל")[0]?.key, "9");
  assert.deepEqual(resolveCustomer([dirty], "אם אי אס מדיקל"), { ok: true, key: "9", name: dirty.name });
  assert.deepEqual(resolveCustomer([dirty], "\u200e9\u200f"), { ok: true, key: "9", name: dirty.name });
  // שם עם סימנים שנבחר מההשלמה ("שם · מפתח" כמו שהמסך שם בשדה, עם הסימנים) נפתר עם הבחירה
  assert.deepEqual(resolveCustomer([dirty], `${dirty.name} · 9`, "9"), { ok: true, key: "9", name: dirty.name });
  assert.deepEqual(resolveCustomer([dirty], "אם.אי.אס. מדיקל · 9", "9"), { ok: true, key: "9", name: dirty.name });
});

test("לכל היותר 20 הצעות, והדיבאונס 200ms", () => {
  const many = Array.from({ length: 80 }, (_, i) => ({ key: String(1000 + i), name: `לקוח ${i}` }));
  assert.equal(suggestCustomers(many, "לקוח").length, SUGGEST_MAX);
  assert.equal(SUGGEST_MAX, 20);
  assert.equal(SUGGEST_DEBOUNCE_MS, 200);
  const items = Array.from({ length: 80 }, (_, i) => ({ itemKey: `K${i}`, itemName: `קופסה ${i}` }));
  assert.equal(suggestItems(items, "קופסה").length, 20);
});

test("שם שנבחר מהרשימה (או הוקלד במדויק) נפתר למפתח; ריק = כל הלקוחות", () => {
  assert.deepEqual(resolveCustomer(accounts, ""), { ok: true, key: "", name: "" });
  assert.deepEqual(resolveCustomer(accounts, `${MEDICAL.name} · ${MEDICAL.key}`, MEDICAL.key), { ok: true, key: "30456", name: MEDICAL.name });
  // כמו בדיווח: השם המלא הוקלד (בלי לבחור) — נפתר לאותו לקוח, לא עובר כמפתח
  const typed = resolveCustomer(accounts, MEDICAL.name);
  assert.deepEqual(typed, { ok: true, key: "30456", name: MEDICAL.name });
  assert.equal(resolveCustomer(accounts, "אם אי אס לקוח לג בעמ").ok, true);
  assert.deepEqual(resolveCustomer(accounts, "30456"), { ok: true, key: "30456", name: MEDICAL.name });
  assert.deepEqual(resolveCustomer(accounts, "a-77"), { ok: true, key: "A-77", name: "Acme Labs Ltd." });
});

test("טקסט שלא נפתר ללקוח אחד: reason=pick (המסך: 'בחרו לקוח מהרשימה'), ושום שאילתה שקטה עם 0 תוצאות", () => {
  for (const text of ["מדיקל", "לא קיים בכלל", "99999", "כפול שם"]) {
    const r = resolveCustomer(accounts, text);
    assert.equal(r.ok, false, text);
    assert.equal(r.ok === false && r.reason, "pick");
  }
  // בחירה ישנה אחרי שהטקסט שונה: לא תקפה
  assert.equal(resolveCustomer(accounts, "משהו אחר", MEDICAL.key).ok, false);
});

test("הרשימה לא נטענה או ריקה: מפתח מספרי עובר, שם — reason=no-list (הודעה נפרדת, לא 'בחרו לקוח')", () => {
  for (const none of [null, []]) {
    assert.deepEqual(resolveCustomer(none, "30456"), { ok: true, key: "30456", name: "" });
    assert.deepEqual(resolveCustomer(none, MEDICAL.name), { ok: false, reason: "no-list" });
  }
});

test("המפתח שנפתר מהשם מגיע לשאילתת המסמכים של כל סוגי המסמכים (אותו מסנן)", () => {
  const r = resolveCustomer(accounts, MEDICAL.name);
  assert.ok(r.ok && r.key);
  const key = r.ok ? r.key : "";
  assert.deepEqual([...REPORT_GROUPS].sort(), ["credits", "invoices", "notes", "orders", "returns"]);
  for (const group of REPORT_GROUPS) {
    const p = parseHashParams("docs", { group, from: "2025-01-01", to: "2026-11-23", key });
    assert.equal(p.kind, "docs");
    assert.equal(p.kind === "docs" && p.key, "30456", group);
    assert.ok(p.kind === "docs" && p.group in DOC_GROUPS);
  }
  // והסוכן מסנן לפי AccountKey לכל הקבוצות, בשורה אחת (לא רק חשבוניות)
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  assert.match(ps, /\(@key = '' or s\.AccountKey = @key\) and \$ScopeDoc/);
});

test("בלי מפתח — כל הלקוחות כמו קודם (אותה שאילתה)", () => {
  const p = parseHashParams("docs", { group: "invoices", from: "2025-01-01", to: "2026-11-23" });
  assert.equal(p.kind === "docs" && p.key, "");
});

const items = [
  { itemKey: "1042", itemName: "קופסת קרטון מוזהבת", alterNum: "DIE-77" },
  { itemKey: "1043", itemName: "מגש לבן קטן", alterNum: "" },
  { itemKey: "SKU-9", itemName: "מדבקה זהב", alterNum: "" },
];

test("פריט: כל חלק מהשם (מכיל, לא רק תחילת מילה), מק״ט או מבלט", () => {
  assert.deepEqual(suggestItems(items, "מוזהב").map((i) => i.itemKey), ["1042"]);
  assert.deepEqual(suggestItems(items, "זהב").map((i) => i.itemKey).sort(), ["1042", "SKU-9"]);
  assert.equal(suggestItems(items, "1042")[0]?.itemKey, "1042");
  assert.equal(suggestItems(items, "104").length, 2);
  assert.equal(suggestItems(items, "sku9")[0]?.itemKey, "SKU-9");
  assert.equal(suggestItems(items, "die 77")[0]?.itemKey, "1042");
  assert.deepEqual(itemSuggestion(items[0]!), { id: "1042", label: "קופסת קרטון מוזהבת", sub: "1042" });
});

test("סינון הרשימה בכרטיס הלקוח: ריק מציג הכל, אחרת רק התואמים, הסדר נשמר", () => {
  assert.equal(filterItems(items, "").length, 3);
  assert.deepEqual(filterItems(items, "זהב").map((i) => i.itemKey), ["1042", "SKU-9"]);
  assert.deepEqual(filterItems(items, "xyz"), []);
});

test("הרכיב: שדה טקסט (לא מספר) ללא השלמת דפדפן, ARIA combobox, ובלי type=number בשדה הלקוח", () => {
  const cb = readFileSync("src/components/hash-combobox.tsx", "utf8");
  assert.match(cb, /type="text"/);
  assert.match(cb, /inputMode="search"/);
  assert.match(cb, /autoComplete="off"/);
  assert.match(cb, /role="combobox"/);
  assert.match(cb, /role="listbox"/);
  assert.match(cb, /aria-activedescendant/);
  assert.match(cb, /SUGGEST_DEBOUNCE_MS/);
  const reports = readFileSync("src/components/hash-reports.tsx", "utf8");
  assert.match(reports, /<HashCombobox/);
  assert.doesNotMatch(reports, /type="number"/);
  // הבחירה ב־click ולא ב־pointerdown: במגע, נגיעה לגלילת הרשימה לא בוחרת לקוח. mousedown רק שומר פוקוס
  assert.doesNotMatch(cb, /onPointerDown/);
  assert.match(cb, /onMouseDown=\{\(e\) => e\.preventDefault\(\)\}/);
  assert.match(cb, /onClick=\{\(\) => pick\(s\)\}/);
  assert.match(cb, /onPointerEnter/);
  // טקסט שהוקלד לפני שהרשימה נטענה מקבל הצעות כשהיא מגיעה
  assert.match(cb, /\[value, listVersion\]/);
});

test("המסך: טעינת הרשימה עם catch, הודעה נפרדת וניסיון חוזר, וה־PICK העברי לא בקוד הריצה", () => {
  const reports = readFileSync("src/components/hash-reports.tsx", "utf8");
  assert.match(reports, /onFail: \(\) => setListFailed\(true\)/);
  assert.match(reports, /t\("hash\.cb\.noList"\)/);
  assert.match(reports, /t\("hash\.cb\.retry"\)/);
  assert.match(reports, /listVersion=\{accounts\?\.length \?\? -1\}/);
  assert.match(reports, /useMemo\(\(\) => filterItems\(d\.items, find\)/);
  assert.doesNotMatch(readFileSync("src/lib/mes/rules/hash-suggest.ts", "utf8"), /בחרו לקוח/);
});

// ---- טעינת רשימת הלקוחות במסך (תיקון ללולאת בקשות אינסופית ברשימה ריקה)
const tick = () => new Promise((r) => setTimeout(r, 0));
const harness = (loads: Array<() => Promise<{ accounts: unknown[] } | null>>) => {
  const log = { loads: 0, lists: 0, fails: 0 };
  const start = () =>
    runListLoad({
      fresh: () => null,
      load: () => loads[Math.min(log.loads++, loads.length - 1)]!(),
      onList: () => void log.lists++,
      onFail: () => void log.fails++,
    });
  return { log, start };
};

test("רשימה ריקה: בדיוק בקשה אחת, onFail פעם אחת, ושום בקשה נוספת עד 'נסו שוב'", async () => {
  const h = harness([async () => ({ accounts: [] })]);
  h.start();
  await tick();
  await tick();
  assert.deepEqual(h.log, { loads: 1, lists: 0, fails: 1 });
  await tick();
  assert.equal(h.log.loads, 1);
  // 'נסו שוב' = הפעלה נוספת: בקשה אחת חדשה בדיוק
  h.start();
  await tick();
  assert.deepEqual(h.log, { loads: 2, lists: 0, fails: 2 });
});

test("שגיאה בטעינה: onFail, בלי חריגה לא מטופלת; 'נסו שוב' שמצליח טוען פעם אחת בדיוק", async () => {
  const h = harness([async () => Promise.reject(new Error("net")), async () => ({ accounts: [{ key: "1" }] })]);
  h.start();
  await tick();
  assert.deepEqual(h.log, { loads: 1, lists: 0, fails: 1 });
  // בזמן שהרשימה לא נטענה מפתח מספרי עדיין עובר
  assert.deepEqual(resolveCustomer(null, "30456"), { ok: true, key: "30456", name: "" });
  h.start();
  await tick();
  assert.deepEqual(h.log, { loads: 2, lists: 1, fails: 1 });
});

test("ביטול (יציאה מהמסך) לפני שהתשובה הגיעה: אף callback", async () => {
  const h = harness([async () => ({ accounts: [{ key: "1" }] })]);
  h.start()();
  await tick();
  assert.deepEqual(h.log, { loads: 1, lists: 0, fails: 0 });
});

test("רשימה טרייה במטמון: בלי בקשה בכלל", async () => {
  let loads = 0;
  let got = 0;
  runListLoad({ fresh: () => ({ accounts: [{ key: "1" }] }), load: async () => (loads++, null), onList: () => void got++, onFail: () => assert.fail("fail") });
  await tick();
  assert.deepEqual({ loads, got }, { loads: 0, got: 1 });
});

test("המסך: ה־effect תלוי רק ב־[userId, attempt] (לא ב־gaz) ו'נסו שוב' הוא הדרך היחידה לטעון שוב", () => {
  const reports = readFileSync("src/components/hash-reports.tsx", "utf8");
  assert.match(reports, /runListLoad\(\{[\s\S]{0,400}\[userId, attempt\]/);
  assert.doesNotMatch(reports, /\[gaz, userId, attempt\]/);
});
