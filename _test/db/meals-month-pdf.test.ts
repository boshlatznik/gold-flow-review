// הדוח החודשי של הארוחות בשני קובצי PDF (הבעלים 30.11.2026: "שני הדוחות האלה זה הפורמט לשליחה בסוף כל חודש, לא כמו שנשלח ע״י המערכת");
// למסעדה — דוח לפי ימים (הבעלים 1.12.2026 17:41: "הדוח למסעדה הוא "דוח לפי ימים". הדוח הקודם למסעדה לא נדרש יותר").
// הנתונים כאן מזויפים (שמות בדויים), אבל המספרים הם של נובמבר 2026: 178 מנות = 77 ידני (1–11.11, טווח לאדם) + 101 מהמערכת
// (13 ימים מ־12.11); מסעדה 6,942 + 100 = 7,042; מעביד 3,204 + 100 = 3,304; עובד 3,738; משלוח 10 × ₪10 = ₪100.
// הבעלים 1.12.2026 ("לא צריך זה תוקן חד פעמית וזהו"): בלי טבלה חדשה; הדוח לפי ימים מראה את ימי המערכת, והספירה הידנית בשורת מידע אחת.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { visualRtl } from "@/lib/mes/rules/bidi-line";
import { deliveryFee } from "@/modules/meals/rules/automation";
import {
  accountingSpec,
  buildMonthReport,
  byDayRows,
  byDaySpec,
  checkMonthComplete,
  manualLine,
  FORBIDDEN_FOR_RESTAURANT,
  NO_SOURCE_SPLIT,
  specText,
  workdaysText,
} from "@/modules/meals/rules/month-report";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** 17 שמות בדויים: 15 בשני המקורות, אחד רק בקובץ הידני ("חדש"), אחד רק במערכת */
const BOTH = [
  "אלון ברק",
  "בני גל",
  "גלית דור",
  "דני הדר",
  "הילה ורד",
  "ורד זהבי",
  "זאב חן",
  "חגית טל",
  "טובה ים",
  "יואב כרם",
  "כנרת לב",
  "לאה מור",
  "משה נוי",
  "נגה סער",
  "סיון עוז",
];
const MANUAL_ONLY = "עמית פז";
const SYSTEM_ONLY = "Pim T.";

/** הספירה הידנית של 1–11.11 כמו בדוח הייחוס: 77 מנות ב־9 ימים. נשמרת כשורה אחת לאדם (טווח), כמו ב־meal_manual_counts */
const MANUAL_DAYS: [string, number][] = [
  ["2026-11-01", 10],
  ["2026-11-02", 10],
  ["2026-11-03", 7],
  ["2026-11-04", 8],
  ["2026-11-05", 10],
  ["2026-11-08", 9],
  ["2026-11-09", 7],
  ["2026-11-10", 8],
  ["2026-11-11", 8],
];
/** המערכת מ־12.11: 13 ימים, 101 מנות; 12.11 = 11. שלושה ימים של 10 ומעלה (בלי משלוח) — 10 ימי משלוח */
const SYS_DAYS: [string, number][] = [
  ["2026-11-12", 11],
  ["2026-11-15", 7],
  ["2026-11-16", 7],
  ["2026-11-17", 8],
  ["2026-11-18", 6],
  ["2026-11-19", 7],
  ["2026-11-22", 10],
  ["2026-11-23", 10],
  ["2026-11-24", 7],
  ["2026-11-25", 8],
  ["2026-11-26", 6],
  ["2026-11-29", 7],
  ["2026-11-30", 7],
];
/** n שמות מתוך הרשימה, מסובבים מ־offset (כל שם פעם אחת ביום) */
const pick = (names: string[], n: number, offset: number) =>
  Array.from({ length: n }, (_, i) => names[(offset + i) % names.length]!);

/** ידני: שורה אחת לאדם, 1.11–11.11 (16 שורות, 77 מנות) */
const MANUAL = (() => {
  const per = new Map<string, number>();
  MANUAL_DAYS.forEach(([, n], k) =>
    pick([...BOTH, MANUAL_ONLY], n, k * 5).forEach((name) => per.set(name, (per.get(name) ?? 0) + 1)),
  );
  return [...per].map(([name, meals]) => ({ name, meals, from: "2026-11-01", to: "2026-11-11" }));
})();
/** מערכת: 101 הזמנות מ־12.11, ועוד 2 הזמנות ב־10–11.11 שכבר בקובץ — לא נספרות פעמיים */
function systemOrders(): { name: string; day: string }[] {
  const out = SYS_DAYS.flatMap(([day, n], k) =>
    pick([...BOTH, SYSTEM_ONLY], n, k * 3).map((name) => ({ name, day })),
  );
  out.push(
    { name: BOTH[0]!, day: "2026-11-10" },
    { name: BOTH[0]!, day: "2026-11-11" },
  );
  return out;
}
/** דמי משלוח כמו שנרשמו (פחות מ־10 מנות = 10 ₪), ויום ידני (5.11) שלא נכנס */
const FEES = [
  ...SYS_DAYS.map(([day, n]) => ({ day, fee: deliveryFee(n) })),
  { day: "2026-11-05", fee: 10 },
];

const novReport = () =>
  buildMonthReport({
    month: "2026-11",
    plantName: "אות הזהב",
    system: systemOrders(),
    manual: MANUAL,
    fees: FEES,
  });

test("rules: November's numbers — 178 = 77 + 101, employer 3,204 + 100, employee 3,738", () => {
  const r = novReport();
  assert.equal(MANUAL.length, 16);
  assert.deepEqual(r.totals, { manual: 77, system: 101, total: 178 });
  assert.deepEqual(r.manual, {
    from: "2026-11-01",
    to: "2026-11-11",
    workdays: 9,
    meals: 77,
  });
  assert.deepEqual(r.system, {
    from: "2026-11-12",
    to: "2026-11-30",
    meals: 101,
    people: 16,
  });
  assert.deepEqual(
    r.fees,
    { days: 10, nis: 100 },
    "only system days; 5.11 (manual) is not added",
  );
  assert.equal(r.rows.length, 17);
  assert.deepEqual(
    r.rows.filter((x) => x.isNew).map((x) => x.name),
    [MANUAL_ONLY],
    "only the name that is only in the manual file is new",
  );

  const acc = accountingSpec(r);
  assert.deepEqual(acc.head, [
    "עובד",
    "תחילת החודש (ידני)",
    "מהמערכת",
    "סה״כ ארוחות",
    "עלות מעביד (₪18)",
    "עלות עובד (₪21)",
  ]);
  assert.deepEqual(
    acc.foot.map((c) => c.text),
    ["סה״כ", "77", "101", "178", "₪3,204", "₪3,738"],
  );
  assert.deepEqual(acc.meta, ["מחיר מנה למעביד: ₪18", "מחיר מנה לעובד: ₪21"]);
  assert.equal(acc.title, "דוח ארוחות צהריים – נובמבר 2026 – אות הזהב");
  assert.equal(acc.subtitle, "דוח להנהלת חשבונות");
  assert.deepEqual(acc.period, [
    "תחילת החודש (ידני): מ־1.11.2026 עד 11.11.2026, תשעה ימי עבודה, לפי קובץ שהוזן ידנית.",
    "המערכת: מ־12.11.2026 עד 30.11.2026, לפי סיכום המערכת (101 מנות, 16 עובדים). ימי המערכת שבאקסל לא נספרו פעמיים.",
  ]);
  assert.deepEqual(acc.fees, [
    {
      label: "ימי המערכת (12.11.2026 עד 30.11.2026)",
      value: "10 × ₪10 = ₪100",
    },
    {
      label: "ימי תחילת החודש (1.11.2026 עד 11.11.2026)",
      value: "לא תועדו דמי משלוח במקורות — לא נוספו",
    },
  ]);
  assert.deepEqual(acc.feeTotals, [
    { label: "סה״כ דמי משלוח", value: "₪100" },
    { label: "סה״כ למעביד (ארוחות + משלוח)", value: "₪3,304" },
  ]);

  assert.equal(workdaysText(1), "יום עבודה אחד");
  assert.equal(workdaysText(2), "שני ימי עבודה");
});

test("rules: the restaurant's by-day report — the 13 system days (12.11 = 11), the manual count as one info line (77 meals) and in the totals, 6,942 + 100 = 7,042; no names, no עובד / מעביד / מעסיק, no ידני / מערכת split; nothing held", () => {
  const r = novReport();
  const rows = byDayRows(r);
  assert.equal(rows.length, 13, "system days only: the manual count has no per-day numbers");
  assert.deepEqual(rows[0], { day: "2026-11-12", meals: 11, fee: 0 }, "the 2 system orders of 10–11.11 are in the manual count, not shown again");
  assert.equal(rows.reduce((n, x) => n + x.meals, 0), 101);
  assert.equal(rows.find((x) => x.day === "2026-11-15")!.fee, 10);

  const s = byDaySpec(r);
  assert.equal(s.title, "דוח ארוחות צהריים – נובמבר 2026 – אות הזהב");
  assert.equal(s.subtitle, "סיכום חודשי לפי ימים");
  assert.deepEqual(s.meta, ["מחיר מנה: ₪39"], "no restaurant name in the settings: none");
  assert.deepEqual(byDaySpec(r, "מסעדת הדוגמה").meta, ["מסעדת הדוגמה", "מחיר מנה: ₪39"]);
  assert.deepEqual(s.period, [
    "פירוט לפי ימי הזמנה בלבד: תאריך, יום, מספר מנות, סכום המנות, דמי משלוח וסה״כ ליום. תקופה: 12.11.2026–30.11.2026, 13 ימי הזמנה.",
    "ספירה ידנית לתקופה 01.11.2026–11.11.2026: 77 מנות — לא מפורטת לפי ימים",
    "לימים 01.11.2026–11.11.2026 לא תועדו דמי משלוח במקורות — לא נוספו.",
  ]);
  assert.deepEqual(s.head, ["תאריך", "יום", "מספר מנות", "סכום מנות (₪39)", "משלוח", "סה״כ ליום כולל משלוח"]);
  assert.deepEqual(s.body[0]!.map((c) => c.text), ["12.11.2026", "יום ה'", "11", "₪429", "–", "₪429"]);
  assert.deepEqual(s.body[1]!.map((c) => c.text), ["15.11.2026", "יום א'", "7", "₪273", "₪10", "₪283"]);
  assert.ok(s.body.every((row) => row[5]!.bold), "the day's total is bold");
  assert.deepEqual(s.foot.map((c) => c.text), ["סה״כ חודשי", "13 ימים", "178", "₪6,942", "₪100", "₪7,042"], "the manual 77 is in the totals");
  assert.equal(s.feesTitle, "סיכום לתשלום");
  assert.deepEqual(s.fees, [
    { label: "סכום מנות (178 × ₪39)", value: "₪6,942" },
    { label: "דמי משלוח (₪10 × 10)", value: "₪100" },
  ]);
  assert.deepEqual(s.feeTotals, [{ label: "סה״כ חודשי לתשלום", value: "₪6,942 + ₪100 = ₪7,042" }]);
  assert.equal(
    s.footer,
    "הסכום לפי ₪39 למנה. דמי משלוח ₪10 ביום שבו תועדו, ומסומנים בטבלה. לימים 01.11.2026–11.11.2026 לא תועדו דמי משלוח במקורות — לא נוספו.",
  );
  const text = specText(s);
  assert.doesNotMatch(text, FORBIDDEN_FOR_RESTAURANT, "the restaurant never sees עובד / מעביד / מעסיק");
  assert.doesNotMatch(text.replace(manualLine(r), ""), NO_SOURCE_SPLIT, "no ידני / מערכת split apart from the one info line");
  for (const name of [...BOTH, MANUAL_ONLY, SYSTEM_ONLY]) assert.ok(!text.includes(name), `no names: ${name}`);
  assert.deepEqual(
    checkMonthComplete(r, { lastWorkday: "2026-11-30", orders: {}, fees: {}, orderSent: {} }),
    [],
    "a manual range does not hold the send",
  );
});

test("delivery days are fee days, the last day of the month included; a day with orders and no fee row yet is computed by the automation's own rule (CTO 30.11)", () => {
  // מה שנרשם עד 29.11: 9 ימים × 10 = 90 (12.11, 23.11, 24.11 עם 10 מנות ומעלה — בלי). 30.11: 8 מנות, השורה עוד לא נכתבה בזמן הדוח
  const days = [
    "2026-11-12",
    "2026-11-15",
    "2026-11-16",
    "2026-11-17",
    "2026-11-18",
    "2026-11-19",
    "2026-11-22",
    "2026-11-23",
    "2026-11-24",
    "2026-11-25",
    "2026-11-26",
    "2026-11-29",
    "2026-11-30",
  ];
  const big = new Set(["2026-11-12", "2026-11-23", "2026-11-24"]);
  const system = days.flatMap((day) =>
    Array.from(
      { length: day === "2026-11-30" ? 8 : big.has(day) ? 10 : 5 },
      (_, i) => ({ name: `שם ${i}`, day }),
    ),
  );
  const recorded = days
    .filter((d) => d !== "2026-11-30")
    .map((day) => ({ day, fee: big.has(day) ? 0 : 10 }));
  const r = buildMonthReport({
    month: "2026-11",
    plantName: "אות הזהב",
    system,
    manual: MANUAL,
    fees: recorded,
  });
  assert.deepEqual(
    r.fees,
    { days: 10, nis: 100 },
    "9 recorded fee days + 30.11 computed (8 < 10 meals)",
  );
  assert.equal(r.system.to, "2026-11-30", "the last day is inside the range");
  assert.deepEqual(
    buildMonthReport({
      month: "2026-11",
      plantName: "x",
      system,
      manual: MANUAL,
      fees: [...recorded, { day: "2026-11-30", fee: 10 }],
    }).fees,
    { days: 10, nis: 100 },
    "with the row written: the same",
  );
  assert.deepEqual(
    buildMonthReport({
      month: "2026-11",
      plantName: "x",
      system,
      manual: MANUAL,
      fees: [...recorded, { day: "2026-11-30", fee: 0 }],
    }).fees,
    { days: 9, nis: 90 },
    "a recorded row always wins over the rule",
  );
  const tenOn30 = system.concat([
    { name: "שם 8", day: "2026-11-30" },
    { name: "שם 9", day: "2026-11-30" },
  ]);
  assert.deepEqual(
    buildMonthReport({
      month: "2026-11",
      plantName: "x",
      system: tenOn30,
      manual: MANUAL,
      fees: recorded,
    }).fees,
    { days: 9, nis: 90 },
    "10 meals on the last day: no fee, as in the automation",
  );
});

test("rules: a month with no manual file has no ידני column, no manual line, and counts from the 1st", () => {
  const dec = buildMonthReport({
    month: "2026-12",
    plantName: "אות הזהב",
    system: [
      { name: "אלון ברק", day: "2026-12-01" },
      { name: "בני גל", day: "2026-12-01" },
    ],
    manual: [],
    fees: [{ day: "2026-12-01", fee: 10 }],
  });
  assert.equal(dec.manual, null);
  assert.doesNotMatch(specText(accountingSpec(dec)), /ידני|חדש|תחילת החודש/);
  assert.equal(accountingSpec(dec).period.length, 1);
  assert.equal(accountingSpec(dec).fees.length, 1);
  const byDay = byDaySpec(dec);
  assert.doesNotMatch(specText(byDay), /ידני|חדש|תחילת החודש|לא תועדו/);
  assert.equal(manualLine(dec), "");
  assert.equal(byDay.period.length, 1, "no manual-days note");
  assert.equal(byDay.footer, "הסכום לפי ₪39 למנה. דמי משלוח ₪10 ביום שבו תועדו, ומסומנים בטבלה.");
  assert.deepEqual(byDay.foot.map((c) => c.text), ["סה״כ חודשי", "1 ימים", "2", "₪78", "₪10", "₪88"]);
  assert.match(byDay.period[0]!, /תקופה: 01\.12\.2026–01\.12\.2026, יום הזמנה אחד\.$/);
  assert.deepEqual(accountingSpec(dec).head, [
    "עובד",
    "מהמערכת",
    "סה״כ ארוחות",
    "עלות מעביד (₪18)",
    "עלות עובד (₪21)",
  ]);
  assert.deepEqual(accountingSpec(dec).period, [
    "המערכת: מ־1.12.2026 עד 31.12.2026, לפי סיכום המערכת (2 מנות, 2 עובדים).",
  ]);
  assert.doesNotMatch(specText(byDay), FORBIDDEN_FOR_RESTAURANT);
});

test("bidi: a shekel sign next to a number stays with the number inside Hebrew (₪39, not 39₪)", () => {
  assert.equal(visualRtl("מחיר מנה: ₪39"), "₪39 :הנמ ריחמ");
  assert.equal(visualRtl("₪3,186"), "₪3,186");
  assert.equal(
    visualRtl("הקובץ (₪18 / ₪21 למנה)", { numbers: true }),
    "(הנמל ₪21 / ₪18) ץבוקה",
    "two amounts in Hebrew read right to left, as in a browser",
  );
  assert.equal(
    visualRtl("מ־1.11.2026 עד 11.11.2026", { numbers: true }),
    "11.11.2026 דע 1.11.2026־מ",
    "a date keeps its dots",
  );
});

// ───────────── מהמסד ועד שני הקבצים ─────────────

async function plant(name: string) {
  const uid = `mp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(
    `insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`,
    [uid, "בעלים", `${uid}@t.test`],
  );
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(
    `insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true) on conflict do nothing`,
    [p.plantId],
  );
  return p.plantId as string;
}

async function pdfText(bytes: Buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const { text, totalPages } = await extractText(pdf, { mergePages: true });
  const [x0, y0, w, h] = (await pdf.getPage(1)).view as number[];
  return {
    text: text as string,
    pages: totalPages as number,
    size: [Math.round(w! - x0!), Math.round(h! - y0!)],
  };
}
/** המילה, כפי שהיא נכתבה בסדר הלוגי או החזותי */
const hasWord = (text: string, re: RegExp) =>
  re.test(text) || re.test([...text].reverse().join(""));

const MANUAL_CSV = [
  "שם,ארוחות,מתאריך,עד תאריך",
  ...MANUAL.map((m, i) =>
    i === 0
      ? `${m.name},${m.meals},1.11.2026,11.11.2026`
      : `${m.name},${m.meals},,`,
  ),
].join("\n");

test("import of the manual count: preview first, twice = once, a changed value is a conflict and not written", async () => {
  const plantId = await plant("מפעל ידני");
  const imp = await import("@/modules/meals/automation-api");
  const preview = must(
    await imp.previewMealsImport({ kind: "manual", text: MANUAL_CSV } as never),
  );
  assert.deepEqual(
    [preview.add, preview.same, preview.conflicts.length, preview.errors],
    [16, 0, 0, []],
  );
  assert.equal(
    (await raw(`select count(*)::int as n from meal_manual_counts where plant_id = $1`, [plantId]))[0]!.n,
    0,
    "the preview writes nothing",
  );
  assert.equal(
    must(
      await imp.runMealsImport({
        kind: "manual",
        text: MANUAL_CSV,
        fingerprint: preview.fingerprint,
      } as never),
    ).written,
    16,
  );
  const again = must(
    await imp.previewMealsImport({ kind: "manual", text: MANUAL_CSV } as never),
  );
  assert.deepEqual([again.add, again.same], [0, 16]);
  const first = `${MANUAL[1]!.name},${MANUAL[1]!.meals},,`;
  assert.ok(MANUAL_CSV.includes(first));
  const changed = MANUAL_CSV.replace(first, `${MANUAL[1]!.name},${MANUAL[1]!.meals + 3},,`);
  const conflict = must(
    await imp.previewMealsImport({ kind: "manual", text: changed } as never),
  );
  assert.equal(conflict.conflicts.length, 1);
  assert.equal(
    must(
      await imp.runMealsImport({
        kind: "manual",
        text: changed,
        fingerprint: conflict.fingerprint,
      } as never),
    ).written,
    0,
  );
  const rows = await raw(
    `select sum(meals)::int as meals, count(*)::int as n, min(from_day)::text as f, max(to_day)::text as t from meal_manual_counts where plant_id = $1 and month = '2026-11'`,
    [plantId],
  );
  assert.deepEqual(rows[0], { meals: 77, n: 16, f: "2026-11-01", t: "2026-11-11" });
  const bad = must(
    await imp.previewMealsImport({
      kind: "manual",
      text: "שם,ארוחות\nא,3",
    } as never),
  );
  assert.match(bad.errors[0]!, /חסרה עמודת/);
});

test("from the database: both PDFs are one A4 portrait page with November's totals; the restaurant's is by day (system days + one manual info line) with no names and no עובד / מעביד / מעסיק; December has no manual line; the read-only query sees the same", async () => {
  const plantId = await plant("אות הזהב");
  const ids = new Map<string, string>();
  for (const o of systemOrders()) {
    if (!ids.has(o.name))
      ids.set(o.name, `u-${crypto.randomUUID().slice(0, 8)}`);
    await raw(
      `insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, $2, $3::date, $4, '[]'::jsonb)`,
      [plantId, ids.get(o.name), o.day, o.name],
    );
  }
  for (const m of MANUAL)
    await raw(
      `insert into meal_manual_counts (plant_id, month, name, meals, from_day, to_day) values ($1, '2026-11', $2, $3, $4::date, $5::date)`,
      [plantId, m.name, m.meals, m.from, m.to],
    );
  for (const f of FEES)
    await raw(
      `insert into meal_delivery_fees (plant_id, day, portions, fee_nis, source) values ($1, $2::date, $3, $4, 'import')`,
      [plantId, f.day, f.fee ? 5 : 12, f.fee],
    );
  await raw(
    `insert into meal_orders (plant_id, user_id, day, user_name, items) values ($1, 'u-dec', '2026-12-01', 'אלון ברק', '[]'::jsonb)`,
    [plantId],
  );

  const { monthPdfs } = await import("@/modules/meals/server/views.server");
  const [acc, rest] = await monthPdfs(
    await getSql(),
    plantId,
    "אות הזהב",
    "2026-11",
  );
  assert.deepEqual(
    [acc!.filename, rest!.filename],
    ["ארוחות-11-2026-הנהלת-חשבונות.pdf", "ארוחות-11-2026-מסעדה-לפי-ימים.pdf"],
  );
  // דוגמאות עם שמות בדויים ל־docs/samples (MEALS_SAMPLES=1)
  if (process.env.MEALS_SAMPLES) {
    const { writeFileSync } = await import("node:fs");
    writeFileSync("docs/samples/meals-month-2026-11-accounting.pdf", acc!.content);
    writeFileSync("docs/samples/meals-month-2026-11-restaurant-by-day.pdf", rest!.content);
  }
  const a = await pdfText(acc!.content);
  const r = await pdfText(rest!.content);
  for (const d of [a, r]) {
    assert.equal(d.pages, 1, "one page");
    assert.deepEqual(d.size, [595, 842], "A4 portrait");
    for (const s of ["178", "₪100", "נובמבר"])
      assert.ok(d.text.includes(s), `missing ${s}`);
  }
  for (const s of [
    "77",
    "101",
    "10 × ₪10 = ₪100",
    "סה״כ ארוחות",
    "חדש",
    "1.11.2026",
    "12.11.2026",
    "₪3,204",
    "₪3,738",
    "₪3,304",
    "דוח להנהלת חשבונות",
    "עלות מעביד",
    "סה״כ למעביד",
  ])
    assert.ok(a.text.includes(s), `accounting: missing ${s}`);
  for (const s of [
    "סיכום חודשי לפי ימים",
    "12.11.2026",
    "30.11.2026",
    "77 מנות",
    "לא מפורטת לפי ימים",
    "₪6,942",
    "₪7,042",
    "₪6,942 + ₪100 = ₪7,042",
    "סה״כ חודשי",
    "13 ימי הזמנה",
    "סיכום לתשלום",
    "₪39",
  ])
    assert.ok(r.text.includes(s), `by day: missing ${s}`);
  assert.ok(
    !hasWord(r.text, FORBIDDEN_FOR_RESTAURANT),
    "the restaurant PDF has no עובד / מעביד / מעסיק",
  );
  assert.ok(!hasWord(r.text, /מערכת/), "the restaurant PDF has no מערכת");
  for (const name of [...BOTH, MANUAL_ONLY])
    assert.ok(!r.text.includes(name) && !hasWord(r.text, new RegExp(name)), `the restaurant PDF has no names: ${name}`);
  assert.ok(
    hasWord(a.text, /עובד/),
    "the check itself finds the word in the accounting PDF",
  );

  const [decAcc, decRest] = await monthPdfs(
    await getSql(),
    plantId,
    "אות הזהב",
    "2026-12",
  );
  for (const f of [decAcc!, decRest!]) {
    const d = await pdfText(f.content);
    assert.ok(!hasWord(d.text, /ידני/), "December: no ידני column");
    assert.ok(d.text.includes("1.12.2026"));
  }

  const { checkStatement } = await import("../../scripts/db-read.mjs");
  const check = checkStatement(
    readFileSync("scripts/db-read/meals-nov-report.sql", "utf8"),
  ) as { ok: boolean; statement: string };
  assert.ok(check.ok, "the runner accepts the query");
  const out = (await raw(check.statement)).filter(
    (x: any) => x.plant_id === plantId,
  ) as any[];
  const total = out.find((x) => x.section === "system_total")!;
  assert.deepEqual(
    [total.meals_all, total.before_12, total.from_12],
    [103, 2, 101],
    "103 November orders: 2 on manual days, 101 from 12.11 (December's is outside)",
  );
  const fee = out.find((x) => x.section === "fee_total")!;
  assert.equal(fee.from_12, 10);
  assert.equal(fee.source, "sum from 12.11: 100");
  assert.equal(out.filter((x) => x.section === "system_person").length, 16);
});
