/**
 * הדוח החודשי של הארוחות כשני קובצי PDF (הבעלים 30.11.2026: "שני הדוחות האלה זה הפורמט לשליחה בסוף כל חודש, לא כמו שנשלח ע״י המערכת"):
 *   1. להנהלת חשבונות — ארוחות לכל עובד, עלות מעביד (₪18) ועלות עובד (₪21), דמי משלוח, סה״כ למעביד.
 *   2. למסעדה — דוח לפי ימים (הבעלים 1.12.2026 17:41: "הדוח למסעדה הוא "דוח לפי ימים". הדוח הקודם למסעדה לא נדרש יותר"): יום, מנות,
 *      ₪39 למנה, דמי משלוח, סה״כ ליום ולחודש. בלי שמות, בלי המילים עובד / מעביד / מעסיק, ובלי חלוקה ידני / מערכת.
 * כאן רק הכללים: החישוב והטקסטים (DocSpec). הציור ב־server/month-pdf.server.ts.
 *
 * ימים ידניים: בתחילת נובמבר 2026 (1–11.11) הארוחות נספרו בקובץ שהוזן ידנית (meal_manual_counts). המערכת נספרת רק מהיום שאחרי
 * סוף הקובץ, כך שיום שבקובץ לא נספר פעמיים. בלי קובץ ידני לחודש — אין עמודת "ידני", והכול מהמערכת (מדצמבר 2026).
 * דמי המשלוח רק מ־meal_delivery_fees בימי המערכת; לימים הידניים לא נוספים.
 * בדוח לפי ימים (הבעלים 1.12.2026: "לא צריך זה תוקן חד פעמית וזהו") — רק ימי המערכת. ספירה ידנית לא מפורטת לפי ימים: שורת מידע אחת
 * ("ספירה ידנית לתקופה …: N מנות — לא מפורטת לפי ימים") ו־N נכנס לסה״כ. לא עוצר את השליחה.
 */
import { deliveryFee } from "./automation";
import { mealDaysOf } from "./meals";

/** המחירים, במקום אחד. אין להם הגדרה בניהול → ארוחות */
export const MEAL_PRICES = {
  employer: 18,
  employee: 21,
  restaurant: 39,
  delivery: 10,
} as const;

export type ManualCount = {
  name: string;
  meals: number;
  from: string;
  to: string;
};
export type SystemOrder = { name: string; day: string };
export type FeeDay = { day: string; fee: number };

export type ReportRow = {
  name: string;
  manual: number;
  system: number;
  total: number;
  isNew: boolean;
};
export type MonthReport = {
  month: string;
  plantName: string;
  manual: { from: string; to: string; workdays: number; meals: number } | null;
  system: { from: string; to: string; meals: number; people: number };
  rows: ReportRow[];
  totals: { manual: number; system: number; total: number };
  fees: { days: number; nis: number };
  /** כל יום בטווח המערכת שיש בו הזמנות או שורת משלוח: כמה נספרו ומה דמי המשלוח שנכנסו לסכום */
  daily: { day: string; meals: number; fee: number; feeFrom: "recorded" | "rule" }[];
};

const HE_MONTHS = [
  "ינואר",
  "פברואר",
  "מרץ",
  "אפריל",
  "מאי",
  "יוני",
  "יולי",
  "אוגוסט",
  "ספטמבר",
  "אוקטובר",
  "נובמבר",
  "דצמבר",
];
export const hebrewMonth = (month: string) =>
  HE_MONTHS[Number(month.slice(5, 7)) - 1] ?? month;

/** 2026-11-01 → 1.11.2026 (בלי אפס מוביל, כמו בדוח שהבעלים שלח) */
export const shortDate = (ymd: string) => {
  const [y, m, d] = ymd.split("-");
  return `${Number(d)}.${Number(m)}.${y}`;
};

/** ₪3,186 */
export const nis = (n: number) => `₪${Math.round(n).toLocaleString("en-US")}`;

const lastDayOf = (month: string) => {
  const [y, m] = month.split("-").map(Number);
  return `${month}-${String(new Date(Date.UTC(y!, m!, 0)).getUTCDate()).padStart(2, "0")}`;
};
const nextDay = (ymd: string) =>
  new Date(Date.parse(`${ymd}T12:00:00Z`) + 86_400_000)
    .toISOString()
    .slice(0, 10);

/** שם להשוואה בין הקובץ למערכת: בלי רווחים כפולים וגרשיים שונים */
export const nameKey = (s: string) =>
  s
    .normalize("NFC")
    .replace(/[׳']/g, "'")
    .replace(/[״"]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

const WORDS = [
  "",
  "אחד",
  "שניים",
  "שלושה",
  "ארבעה",
  "חמישה",
  "שישה",
  "שבעה",
  "שמונה",
  "תשעה",
  "עשרה",
  "אחד עשר",
  "שנים עשר",
  "שלושה עשר",
  "ארבעה עשר",
  "חמישה עשר",
  "שישה עשר",
  "שבעה עשר",
  "שמונה עשר",
  "תשעה עשר",
  "עשרים",
  "עשרים ואחד",
  "עשרים ושניים",
  "עשרים ושלושה",
];
/** תשעה ימי עבודה / יום עבודה אחד / שני ימי עבודה */
export function workdaysText(n: number): string {
  if (n === 1) return "יום עבודה אחד";
  if (n === 2) return "שני ימי עבודה";
  return `${WORDS[n] ?? String(n)} ימי עבודה`;
}

export function buildMonthReport(input: {
  month: string;
  plantName: string;
  system: SystemOrder[];
  manual: ManualCount[];
  fees: FeeDay[];
}): MonthReport {
  const { month } = input;
  const manualRows = input.manual.filter((r) => r.meals > 0 || r.name);
  const manual = manualRows.length
    ? (() => {
        const from = manualRows.map((r) => r.from).sort()[0]!;
        const to = manualRows
          .map((r) => r.to)
          .sort()
          .at(-1)!;
        return {
          from,
          to,
          workdays: mealDaysOf(month).filter((d) => d >= from && d <= to)
            .length,
          meals: manualRows.reduce((n, r) => n + r.meals, 0),
        };
      })()
    : null;
  const sysFrom = manual ? nextDay(manual.to) : `${month}-01`;
  const sysTo = lastDayOf(month);
  const inSystem = (d: string) => d >= sysFrom && d <= sysTo;

  const people = new Map<string, ReportRow>();
  const row = (name: string) => {
    const k = nameKey(name);
    let r = people.get(k);
    if (!r)
      people.set(
        k,
        (r = {
          name: nameKey(name),
          manual: 0,
          system: 0,
          total: 0,
          isNew: false,
        }),
      );
    return r;
  };
  for (const o of input.system) if (inSystem(o.day)) row(o.name).system += 1;
  for (const m of manualRows) row(m.name).manual += m.meals;
  const rows = [...people.values()]
    .filter((r) => r.manual + r.system > 0)
    .map((r) => ({
      ...r,
      total: r.manual + r.system,
      isNew: manual !== null && r.manual > 0 && r.system === 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "he"));
  const totals = rows.reduce(
    (t, r) => ({
      manual: t.manual + r.manual,
      system: t.system + r.system,
      total: t.total + r.total,
    }),
    { manual: 0, system: 0, total: 0 },
  );
  // ימי משלוח = ימים שנגבו בהם דמי משלוח (לא ימי הזמנה), כולל היום האחרון בחודש. יום עם הזמנות ובלי שורה ב־meal_delivery_fees
  // (הדוח יוצא ב־15:00 של יום העבודה האחרון, ושורת היום נכתבת רק אחרי שה־worker אישר את השליחה למסעדה) מחושב באותו כלל של
  // האוטומציה (deliveryFee: פחות מ־10 מנות = 10 ₪) — אין כלל שני. שורה קיימת (גם מיובאת) תמיד גוברת
  const recorded = new Set(input.fees.map((f) => f.day));
  const perDay = new Map<string, number>();
  for (const o of input.system)
    if (inSystem(o.day)) perDay.set(o.day, (perDay.get(o.day) ?? 0) + 1);
  const computed = [...perDay]
    .filter(([day]) => !recorded.has(day))
    .map(([day, n]) => ({ day, fee: deliveryFee(n) }));
  const feeDays = [...input.fees, ...computed].filter(
    (f) => f.fee > 0 && inSystem(f.day),
  );
  return {
    month,
    plantName: input.plantName,
    manual,
    system: {
      from: sysFrom,
      to: sysTo,
      meals: totals.system,
      people: rows.filter((r) => r.system > 0).length,
    },
    rows,
    totals,
    fees: { days: feeDays.length, nis: feeDays.reduce((n, f) => n + f.fee, 0) },
    daily: [...new Set([...perDay.keys(), ...input.fees.filter((f) => inSystem(f.day)).map((f) => f.day)])].sort().map((day) => {
      const rec = input.fees.find((f) => f.day === day);
      return { day, meals: perDay.get(day) ?? 0, fee: rec ? rec.fee : deliveryFee(perDay.get(day) ?? 0), feeFrom: rec ? ("recorded" as const) : ("rule" as const) };
    }),
  };
}

/**
 * בדיקה קבועה לפני שהדוח החודשי יוצא (הבעלים 30.11.2026 18:50: "חייבים לספור את כל הימים עד היום האחרון בחודש, כולל אותו יום ...
 * בדיקה קבועה, כך שאם היום האחרון לא נכלל בספירה, הדוח לא ייצא"). נבדק מול ספירה ישירה מהמסד, לא מול הדוח עצמו:
 *   • הספירה מסתיימת ביום האחרון בחודש (כולל);
 *   • לכל יום מיום העבודה האחרון עד היום האחרון בחודש שיש בו הזמנות: ההזמנה של היום נסגרה ונשלחה למסעדה (אחרת הספירה לא סופית),
 *     כל ההזמנות שלו נספרו, ודמי המשלוח שלו בסכום — כמו שנרשמו, ואם עוד לא נרשמו — לפי deliveryFee.
 * יום אחרון בלי הזמנות — עובר. מחזיר [] כשהכול תקין, אחרת סיבות בעברית (key — למניעת התראה כפולה).
 */
export function checkMonthComplete(
  r: MonthReport,
  db: { lastWorkday: string; orders: Record<string, number>; fees: Record<string, number>; orderSent: Record<string, boolean> },
): { key: string; text: string }[] {
  const last = lastDayOf(r.month);
  const out: { key: string; text: string }[] = [];
  if (r.system.to !== last) out.push({ key: "range", text: `הספירה מסתיימת ב־${shortDate(r.system.to)} ולא ביום האחרון בחודש (${shortDate(last)})` });
  const from = db.lastWorkday && db.lastWorkday <= last ? db.lastWorkday : last;
  for (let d = from; d <= last; d = nextDay(d)) {
    const n = db.orders[d] ?? 0;
    if (!n) continue;
    const row = r.daily.find((x) => x.day === d);
    if (!db.orderSent[d]) out.push({ key: `open:${d}`, text: `ההזמנה של ${shortDate(d)} (${n} מנות) עוד לא נשלחה למסעדה — הספירה של היום לא סופית` });
    if ((row?.meals ?? 0) !== n) out.push({ key: `count:${d}`, text: `ב־${shortDate(d)} יש ${n} הזמנות, ובדוח נספרו ${row?.meals ?? 0}` });
    const fee = d in db.fees ? db.fees[d]! : deliveryFee(n);
    if ((row?.fee ?? 0) !== fee) out.push({ key: `fee:${d}`, text: `דמי המשלוח של ${shortDate(d)} (${fee} ₪) לא נכנסו לדוח` });
  }
  return out;
}

// ───────────── מה שמופיע בכל PDF (הציור לא מחליט על אף מילה) ─────────────

export type Cell = { text: string; bold?: boolean; tag?: string };
export type DocSpec = {
  docTitle: string;
  title: string;
  subtitle: string;
  meta: string[];
  period: string[];
  /** רוחב העמודה הראשונה (שם), חלק מהרוחב; השאר בשווה */
  firstWidth: number;
  head: string[];
  body: Cell[][];
  foot: Cell[];
  feesTitle: string;
  fees: { label: string; value: string }[];
  feeTotals: { label: string; value: string }[];
  footer: string;
};

const NEW_TAG = "חדש";

function periodLines(r: MonthReport, people: string): string[] {
  const sys = `המערכת: מ־${shortDate(r.system.from)} עד ${shortDate(r.system.to)}, לפי סיכום המערכת (${r.system.meals} מנות, ${r.system.people} ${people}).`;
  if (!r.manual) return [sys];
  return [
    `תחילת החודש (ידני): מ־${shortDate(r.manual.from)} עד ${shortDate(r.manual.to)}, ${workdaysText(r.manual.workdays)}, לפי קובץ שהוזן ידנית.`,
    `${sys} ימי המערכת שבאקסל לא נספרו פעמיים.`,
  ];
}

function feeLines(r: MonthReport) {
  const lines = [
    {
      label: `ימי המערכת (${shortDate(r.system.from)} עד ${shortDate(r.system.to)})`,
      value: `${r.fees.days} × ${nis(MEAL_PRICES.delivery)} = ${nis(r.fees.nis)}`,
    },
  ];
  if (r.manual)
    lines.push({
      label: `ימי תחילת החודש (${shortDate(r.manual.from)} עד ${shortDate(r.manual.to)})`,
      value: "לא תועדו דמי משלוח במקורות — לא נוספו",
    });
  return lines;
}

const titleOf = (r: MonthReport) =>
  `דוח ארוחות צהריים – ${hebrewMonth(r.month)} ${r.month.slice(0, 4)} – ${r.plantName}`;

function countCells(r: MonthReport, x: ReportRow | null): Cell[] {
  const v = x ?? {
    manual: r.totals.manual,
    system: r.totals.system,
    total: r.totals.total,
  };
  return [
    ...(r.manual ? [{ text: String(v.manual) }] : []),
    { text: String(v.system) },
    { text: String(v.total), bold: true },
  ];
}

export function accountingSpec(r: MonthReport): DocSpec {
  const p = MEAL_PRICES;
  const employer = r.totals.total * p.employer;
  return {
    docTitle: `דוח ארוחות ${r.month} – הנהלת חשבונות`,
    title: titleOf(r),
    subtitle: "דוח להנהלת חשבונות",
    meta: [
      `מחיר מנה למעביד: ${nis(p.employer)}`,
      `מחיר מנה לעובד: ${nis(p.employee)}`,
    ],
    period: periodLines(r, "עובדים"),
    firstWidth: 0.26,
    head: [
      "עובד",
      ...(r.manual ? ["תחילת החודש (ידני)"] : []),
      "מהמערכת",
      "סה״כ ארוחות",
      `עלות מעביד (${nis(p.employer)})`,
      `עלות עובד (${nis(p.employee)})`,
    ],
    body: r.rows.map((x) => [
      { text: x.name, tag: x.isNew ? NEW_TAG : undefined },
      ...countCells(r, x),
      { text: nis(x.total * p.employer) },
      { text: nis(x.total * p.employee) },
    ]),
    foot: [
      { text: "סה״כ" },
      ...countCells(r, null),
      { text: nis(employer) },
      { text: nis(r.totals.total * p.employee) },
    ],
    feesTitle: "דמי משלוח",
    fees: feeLines(r),
    feeTotals: [
      { label: "סה״כ דמי משלוח", value: nis(r.fees.nis) },
      {
        label: "סה״כ למעביד (ארוחות + משלוח)",
        value: nis(employer + r.fees.nis),
      },
    ],
    footer: r.manual
      ? `העובדים המסומנים ב״חדש״ מופיעים רק בקובץ הידני, ולא בסיכום המערכת. עלות המעביד והעובד חושבה לפי מספר הארוחות הכולל, במחירי הקובץ (${nis(p.employer)} / ${nis(p.employee)} למנה). דמי המשלוח לפי סיכום המערכת בלבד, ולא הוספו דמי משלוח לימים הידניים.`
      : `עלות המעביד והעובד חושבה לפי מספר הארוחות הכולל (${nis(p.employer)} / ${nis(p.employee)} למנה). דמי המשלוח לפי סיכום המערכת.`,
  };
}

const HE_WEEKDAYS = ["יום א'", "יום ב'", "יום ג'", "יום ד'", "יום ה'", "יום ו'", "שבת"];
/** 2026-11-01 → יום א' */
export const hebrewWeekday = (ymd: string) => HE_WEEKDAYS[new Date(`${ymd}T12:00:00Z`).getUTCDay()]!;
/** 2026-11-01 → 01.11.2026 */
export const paddedDate = (ymd: string) => {
  const [y, m, d] = ymd.split("-");
  return `${d}.${m}.${y}`;
};

/** שורת המידע של הספירה הידנית בדוח לפי ימים (CTO 1.12.2026, מהבעלים) */
export const manualLine = (r: MonthReport) =>
  r.manual ? `ספירה ידנית לתקופה ${paddedDate(r.manual.from)}–${paddedDate(r.manual.to)}: ${r.totals.manual} מנות — לא מפורטת לפי ימים` : "";

export type ByDayRow = { day: string; meals: number; fee: number };
/** ימי ההזמנה במערכת בלבד: מנות היום ודמי המשלוח שנכנסו לסכום. הספירה הידנית לא מפורטת לפי ימים — לא כאן */
export function byDayRows(r: MonthReport): ByDayRow[] {
  return r.daily.filter((d) => d.meals > 0 || d.fee > 0).map((d) => ({ day: d.day, meals: d.meals, fee: Math.max(0, d.fee) }));
}

/**
 * למסעדה: דוח לפי ימים (הבעלים 1.12.2026). אסור שיופיעו "עובד", "מעביד" או "מעסיק" (הבעלים 30.11), שמות, או "ידני" / "מערכת" —
 * הבדיקה ב־_test/db/meals-month-pdf.test.ts. ספירה ידנית (טווח) — שורת מידע אחת, ו־N בסה״כ; לא מנחשים מספרים ליום.
 * restaurantName: שם המסעדה מההגדרות, כשיש (היום אין הגדרה כזו — לא מופיע).
 */
export function byDaySpec(r: MonthReport, restaurantName = ""): DocSpec {
  const price = MEAL_PRICES.restaurant;
  const rows = byDayRows(r);
  const manualMeals = r.manual ? r.totals.manual : 0;
  const meals = rows.reduce((n, x) => n + x.meals, 0) + manualMeals;
  if (meals !== r.totals.total) throw new Error(`הדוח לפי ימים (${meals} מנות) לא שווה לסה״כ החודשי (${r.totals.total} מנות)`);
  const feeDays = rows.filter((x) => x.fee > 0).length;
  const fees = rows.reduce((n, x) => n + x.fee, 0);
  const mealsNis = meals * price;
  const manualNote = r.manual ? `לימים ${paddedDate(r.manual.from)}–${paddedDate(r.manual.to)} לא תועדו דמי משלוח במקורות — לא נוספו.` : "";
  const period = rows.length
    ? `תקופה: ${paddedDate(rows[0]!.day)}–${paddedDate(rows.at(-1)!.day)}, ${rows.length === 1 ? "יום הזמנה אחד" : `${rows.length} ימי הזמנה`}.`
    : "אין ימי הזמנה בחודש.";
  return {
    docTitle: `דוח ארוחות ${r.month} – לפי ימים`,
    title: titleOf(r),
    subtitle: "סיכום חודשי לפי ימים",
    meta: [...(restaurantName.trim() ? [restaurantName.trim()] : []), `מחיר מנה: ${nis(price)}`],
    period: [
      `פירוט לפי ימי הזמנה בלבד: תאריך, יום, מספר מנות, סכום המנות, דמי משלוח וסה״כ ליום. ${period}`,
      ...(r.manual ? [manualLine(r)] : []),
      ...(manualNote ? [manualNote] : []),
    ],
    firstWidth: 1 / 6,
    head: ["תאריך", "יום", "מספר מנות", `סכום מנות (${nis(price)})`, "משלוח", "סה״כ ליום כולל משלוח"],
    body: rows.map((x) => [
      { text: paddedDate(x.day) },
      { text: hebrewWeekday(x.day) },
      { text: String(x.meals) },
      { text: nis(x.meals * price) },
      { text: x.fee > 0 ? nis(x.fee) : "–" },
      { text: nis(x.meals * price + x.fee), bold: true },
    ]),
    foot: [
      { text: "סה״כ חודשי" },
      { text: `${rows.length} ימים` },
      { text: String(meals) },
      { text: nis(mealsNis) },
      { text: nis(fees) },
      { text: nis(mealsNis + fees) },
    ],
    feesTitle: "סיכום לתשלום",
    fees: [
      { label: `סכום מנות (${meals} × ${nis(price)})`, value: nis(mealsNis) },
      { label: `דמי משלוח (${nis(MEAL_PRICES.delivery)} × ${feeDays})`, value: nis(fees) },
    ],
    feeTotals: [{ label: "סה״כ חודשי לתשלום", value: `${nis(mealsNis)} + ${nis(fees)} = ${nis(mealsNis + fees)}` }],
    footer: [`הסכום לפי ${nis(price)} למנה. דמי משלוח ${nis(MEAL_PRICES.delivery)} ביום שבו תועדו, ומסומנים בטבלה.`, manualNote].filter(Boolean).join(" "),
  };
}

/** כל הטקסט של מסמך, לבדיקה */
export const specText = (s: DocSpec) =>
  [
    s.docTitle,
    s.title,
    s.subtitle,
    ...s.meta,
    ...s.period,
    ...s.head,
    ...s.body.flat().flatMap((c) => [c.text, c.tag ?? ""]),
    ...s.foot.map((c) => c.text),
    s.feesTitle,
    ...s.fees.flatMap((f) => [f.label, f.value]),
    ...s.feeTotals.flatMap((f) => [f.label, f.value]),
    s.footer,
  ].join("\n");

export const FORBIDDEN_FOR_RESTAURANT = /עובד|מעביד|מעסיק/;
/** הדוח לפי ימים בלי חלוקה ידני / מערכת (הבעלים 1.12.2026); שורת המידע של הספירה הידנית (manualLine) היא היחידה שמותרת */
export const NO_SOURCE_SPLIT = /ידני|מערכת/;
