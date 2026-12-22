/**
 * קריאת הזמנת רכש לפי מיקום הטקסט בעמוד (שכבת הטקסט של ה־PDF, בלי קריאה אופטית).
 *
 * אחריות: לשייך כל מחרוזת לבלוק או לעמודה לפי הקואורדינטות שלה, ולבנות מזה PulledOrder.
 *   כרגע: הזמנת רכש של custr International LLC (ארה״ב) — הזמנה מחו״ל.
 * לא עושה: לא מתרגם, לא בודק ח.פ./רשם חברות/שם בעברית, לא מוסיף מע״מ, ולא פותח הזמנה.
 *   מחרוזת שהמיקום שלה לא חד־משמעי לא משויכת בשקט: היא נרשמת ב־layoutNotes (ו־AI רק מאשר, ראו confirmLayout).
 */
import { aiFetch, aiKeyPresent } from "@/lib/mes/ai/client";
import type { PulledLine, PulledOrder } from "./po-read";
import type { TextItem } from "./pdf-layout";
import { normalizeCustr } from "@/lib/mes/rules/custr";
import { sameSum } from "@/lib/mes/rules/po-totals";

const OURS = /gold[\s-]*letter|אות\s*הזהב/i;

/** המזמין לפי סימנים בשכבת הטקסט. שם החברה המלא מופיע אצלם רק בלוגו (גרפיקה), לכן הוא נלקח מכאן */
const BUYERS = [{ id: "custr", name: "custr International LLC", test: (all: string) => /custr ITEM/i.test(all) || /@custr\.com/i.test(all) }];

export type LayoutResult = { order: PulledOrder; ambiguous: { text: string; options: string[] }[]; warnings: string[] };

const same = (a: number, b: number, tol = 3) => Math.abs(a - b) <= tol;

function find(items: TextItem[], label: string | RegExp): TextItem | undefined {
  return items.find((i) => (typeof label === "string" ? i.s.toUpperCase() === label.toUpperCase() : label.test(i.s)));
}

/** הערך בתיבה שמתחת לכותרת: הקרוב ביותר מתחת, בטווח הרוחב של הכותרת */
function valueUnder(items: TextItem[], head: TextItem | undefined, labels: Set<TextItem>): string {
  if (!head) return "";
  const hits = items.filter((i) => !labels.has(i) && i.y > head.y + 4 && i.y < head.y + 32 && i.x >= head.x - 35 && i.x <= head.x + head.w + 35);
  hits.sort((a, b) => a.y - b.y || Math.abs(a.x - head.x) - Math.abs(b.x - head.x));
  return hits[0]?.s ?? "";
}

/** תאריך אמריקאי (M/D/YY, MM/DD/YYYY) → YYYY-MM-DD. בהזמנה מארה״ב החודש קודם */
export function usDate(value: string): string {
  const m = value.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return "";
  const month = Number(m[1]);
  const day = Number(m[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  const year = (m[3] ?? "").length === 2 ? `20${m[3]}` : (m[3] ?? "");
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** מחיר כמו שהוא במסמך, בלי עיגול (0.126500 → 0.1265) */
function exactNumber(raw: string): string {
  const n = Number(raw.replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 ? String(n) : "";
}

type Token = { s: string; x: number; y: number; end: number };

/** מחרוזת שעוברת על כמה עמודות (pdf מאחד מילים צמודות) מתפרקת למילים, עם מיקום משוער לפי מספר התווים */
function tokens(item: TextItem): Token[] {
  const words = item.s.split(" ");
  const per = item.w / Math.max(1, item.s.length);
  let at = 0;
  return words.map((s) => {
    const t = { s, x: item.x + at * per, y: item.y, end: item.x + (at + s.length) * per };
    at += s.length + 1;
    return t;
  });
}

/**
 * הזמנת custr. כללי השיוך:
 * • לוגו וכותרת = המזמין. TO = אנחנו (לא לקוח). SHIP TO = יעד האספקה, עם איש הקשר (ATT).
 * • ערך בתיבה = המחרוזת שמתחת לכותרת התיבה (PURCHASE ORDER#, DATE, CUSTOMER PO#, DATE REQUIRED).
 * • הטבלה בכל עמוד שיש בו כותרת טבלה (PO# 154157: ארבע שורות בכל אחד משני עמודים); פרטי ההזמנה מהעמוד הראשון.
 * • בטבלה: מחרוזת משויכת לעמודה שתחילת הכותרת שלה הכי קרובה לתחילתה. רק מחרוזת שמתחילה בכמות, ביחידות או במק״ט
 *   מתפרקת למילים (pdf מאחד שם Units + custr ITEM). תיאור ארוך נשאר שלם, גם כשסופו קרוב יותר לעמודת המחיר.
 *   מחרוזת שמתחילה בתוך מחרוזת קודמת באותה שורה (חופפת לה) היא המשך של אותו תא — כך עמודת custr ITEM
 *   נשארת שלמה גם כשהטקסט שלה גולש מתחת לכותרת DESCRIPTION. שורה הבאה באותו x ממשיכה את אותו תא.
 * • מחרוזת שמתחילה ב־PCX# היא אסמכתה, לא תיאור.
 * • שתי עמודות קרובות כמעט באותה מידה = לא חד־משמעי: נרשם ב־ambiguous ולא משויך בשקט.
 */
export function pullCustrLayout(items: TextItem[]): LayoutResult | null {
  const page = items.filter((i) => i.page === 1);
  const all = page.map((i) => i.s).join("\n");
  const buyer = BUYERS.find((b) => b.test(all));
  if (!buyer) return null;
  const ambiguous: LayoutResult["ambiguous"] = [];

  const H = {
    po: find(page, "PURCHASE ORDER#"),
    date: find(page, "DATE"),
    to: find(page, "TO:"),
    shipTo: find(page, "SHIP TO:"),
    customerPo: find(page, "CUSTOMER PO#"),
    required: find(page, "DATE REQUIRED"),
  };
  const cols = tableCols(page);
  const labels = new Set<TextItem>([...Object.values(H), ...cols.map((c) => c.head)].filter((i): i is TextItem => Boolean(i)));

  // ── בלוקי הכתובת: בין שורת TO / SHIP TO לבין התיבות שמתחת
  const blockTop = Math.min(H.to?.y ?? 9999, H.shipTo?.y ?? 9999);
  const blockBottom = Math.min(H.customerPo?.y ?? 9999, H.required?.y ?? 9999, cols[0]?.head.y ?? 9999);
  const split = (H.shipTo?.x ?? 300) - 10;
  const band = page.filter((i) => !labels.has(i) && i.y > blockTop + 2 && i.y < blockBottom - 2);
  const toBlock = band.filter((i) => i.x < split);
  const shipBlock = band.filter((i) => i.x >= split);
  if (toBlock.length && !toBlock.some((i) => OURS.test(i.s))) {
    ambiguous.push({ text: toBlock.map((i) => i.s).join(" · "), options: ["אנחנו (TO)", "לקוח"] });
  }
  const att = shipBlock.find((i) => /^ATT:/i.test(i.s));
  const place = shipBlock.filter((i) => i !== att).map((i) => i.s);

  // ── טבלת הפריטים: בכל עמוד שיש בו כותרת טבלה
  const pages = [...new Set(items.map((i) => i.page))].sort((a, b) => a - b);
  const tables = pages.map((n) => custrTable(items.filter((i) => i.page === n)));
  const records = tables.flatMap((t) => t.records);
  const refs = tables.flatMap((t) => t.refs);
  ambiguous.push(...tables.flatMap((t) => t.ambiguous));

  const required = usDate(valueUnder(page, H.required, labels));
  const lines: PulledLine[] = records.map((r) => {
    const item = (r.item ?? []).join(" ").replace(/\s+/g, " ").trim();
    return {
      itemCode: (r.item ?? [])[0] ?? "",
      barcode: "",
      description: item,
      qty: String(Math.round(Number((r.qty ?? [])[0]?.replace(/,/g, "") ?? "0")) || ""),
      unitPrice: exactNumber((r.price ?? [])[0] ?? ""),
      due: required,
      details: [...(r.desc ?? []), ...(r.pcx ?? [])].join(" ").trim(),
    };
  });

  const email = all.match(/[A-Z0-9._%+-]+@custr\.com/i)?.[0] ?? "";
  const docTotal = documentTotal(items);
  return {
    ambiguous,
    warnings: totalWarnings(lines, docTotal),
    // הנוהל של custr: מק״ט = PCX#, פרטים = המק״ט של custr, תיאור מסודר (rules/custr.ts)
    order: normalizeCustr({
      customer: buyer.name,
      taxId: "",
      contact: "",
      phone: "",
      email,
      address: "",
      city: "",
      orderNo: valueUnder(page, H.po, labels),
      openedOn: usDate(valueUnder(page, H.date, labels)),
      dueDate: required,
      supplierNo: "",
      docTitle: "",
      endCustomer: "",
      notes: "",
      lines,
      shipToName: place[0] ?? "",
      shipToContact: (att?.s ?? "").replace(/^ATT:\s*/i, "").trim(),
      shipToAddress: place.slice(1, place.length > 1 ? -1 : undefined).join(", "),
      shipToCity: place.length > 1 ? (place.at(-1) ?? "") : "",
      shipToPhone: "",
      supplierContact: "",
      supplierEmail: "",
      registryNote: "",
      foreign: true,
      currency: "USD",
      ...(docTotal != null ? { docTotals: { total: docTotal, exact: true } } : {}),
      customerPo: valueUnder(page, H.customerPo, labels),
      reference: refs.join(" · "),
    }),
  };
}

function tableCols(page: TextItem[]): { key: string; head: TextItem }[] {
  return [
    { key: "qty", head: find(page, "QUANTITY") },
    { key: "units", head: find(page, "Units") },
    { key: "item", head: find(page, "custr ITEM") },
    { key: "desc", head: find(page, "DESCRIPTION") },
    { key: "price", head: find(page, "PRICE") },
    { key: "total", head: find(page, "TOTAL") },
  ].filter((c): c is { key: string; head: TextItem } => Boolean(c.head));
}

type Cell = Record<string, string[]>;

/** טבלת הפריטים של עמוד אחד. עמוד בלי כותרת טבלה (תנאים, נספח) — ריק */
function custrTable(page: TextItem[]): { records: Cell[]; refs: string[]; ambiguous: LayoutResult["ambiguous"] } {
  const cols = tableCols(page);
  const labels = new Set(cols.map((c) => c.head));
  const ambiguous: LayoutResult["ambiguous"] = [];
  const head = cols[0]?.head;
  const footer = Math.min(...page.filter((i) => /^(Freight Amount|Sales Tax|Total Amount|AUTHORIZED SIGNATURE|To ensure prompt payment)/i.test(i.s)).map((i) => i.y), 9999);
  const body = head ? page.filter((i) => !labels.has(i) && i.y > head.y + 6 && i.y < footer - 2) : [];
  const records: Cell[] = [];
  const refs: string[] = [];
  let current: Cell | null = null;
  const carried = new Map<number, string>(); // x של תא שהמשיך לשורה הבאה → העמודה שלו

  const nearest = (x: number): { key: string; tie: string } => {
    const d = cols.map((c) => ({ key: c.key, d: Math.abs(x - c.head.x) })).sort((a, b) => a.d - b.d);
    const tie = d[1] && d[1].d - (d[0]?.d ?? 0) < 6 ? d[1].key : "";
    return { key: d[0]?.key ?? "", tie };
  };

  const rowsOf: TextItem[][] = [];
  for (const item of body) {
    const row = rowsOf.find((r) => same(r[0]!.y, item.y));
    if (row) row.push(item);
    else rowsOf.push([item]);
  }
  for (const row of rowsOf) {
    row.sort((a, b) => a.x - b.x);
    // שורה שמתחילה בכמות בעמודת QUANTITY פותחת פריט חדש
    const lead = row[0];
    if (lead && nearest(lead.x).key === "qty" && /^[\d,]+(\.\d+)?$/.test(lead.s.split(" ")[0] ?? "")) {
      current = {};
      records.push(current);
      carried.clear();
    }
    const placed: { item: TextItem; col: string }[] = [];
    for (const item of row) {
      if (/^PCX#/i.test(item.s)) {
        refs.push(item.s);
        // ה־PCX# של השורה הזו (הנוהל של custr: הוא המק״ט שלה)
        if (current) (current.pcx ??= []).push(item.s);
        continue;
      }
      // חופפת למחרוזת קודמת באותה שורה → המשך של אותו תא
      const over = placed.find((p) => item.x < p.item.x + p.item.w - 1);
      if (over) {
        placed.push({ item, col: over.col });
        carried.set(Math.round(item.x), over.col);
        continue;
      }
      // שורה נוספת באותו x של תא שהמשיך → אותו תא
      const carry = [...carried.entries()].find(([x]) => same(x, item.x));
      if (carry) {
        placed.push({ item, col: carry[1] });
        continue;
      }
      const start = nearest(item.x);
      // מתחילה בתיאור, במחיר או בסה״כ: שלמה בעמודה הזו (סוף של תיאור ארוך קרוב יותר ל־PRICE, ועדיין תיאור)
      if (start.key === "desc" || start.key === "price" || start.key === "total") {
        if (start.tie) ambiguous.push({ text: item.s, options: [start.key, start.tie] });
        placed.push({ item, col: start.key });
        continue;
      }
      // מילה־מילה לפי הכותרת הקרובה; מחרוזת אחת יכולה לעבור על כמה עמודות (Units + custr ITEM)
      for (const t of tokens(item)) {
        const n = nearest(t.x);
        if (n.tie) ambiguous.push({ text: t.s, options: [n.key, n.tie] });
        placed.push({ item: { ...item, s: t.s, x: t.x, w: t.end - t.x }, col: n.key });
      }
    }
    if (!current) continue;
    for (const p of placed) (current[p.col] ??= []).push(p.item.s);
  }
  return { records, refs, ambiguous };
}

/** ה־Total Amount של המסמך: המספר מימין לתווית, בעמוד האחרון שבו היא מופיעה (הוא על כל ההזמנה, גם כשחוזר בכל עמוד) */
function documentTotal(items: TextItem[]): number | null {
  const label = items.filter((i) => /^Total Amount/i.test(i.s)).at(-1);
  if (!label) return null;
  const value = items
    .filter((i) => i.page === label.page && same(i.y, label.y) && i.x > label.x && /^[\d,]+\.\d+$/.test(i.s))
    .sort((a, b) => a.x - b.x)[0];
  const n = value ? Number(value.s.replace(/,/g, "")) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** השורות מול ה־Total Amount: פער = חסרה שורה או מחיר — נרשם למנהל, לא נפתח בשקט */
function totalWarnings(lines: PulledLine[], total: number | null): string[] {
  if (total == null) return [];
  const sum = Math.round(lines.reduce((acc, l) => acc + Number(l.qty) * Number(l.unitPrice), 0) * 100) / 100;
  // קורא מדויק (המחירים כמו שהודפסו): כל פער מעל עיגול, לא רק מעל 0.5% (rules/po-totals.ts sameSum exact)
  if (sameSum(sum, total, true)) return [];
  const f = (n: number) => new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(n);
  return [`סכום השורות שנקראו (${f(sum)}) לא תואם ל־Total Amount במסמך (${f(total)}). לבדוק שורות ומחירים לפני הפתיחה`];
}

/**
 * AI רק מאשר שיוך שהמיקום שלו לא חד־משמעי: הוא לא קורא את ההזמנה ולא משנה ערכים.
 * מחזיר הערות למנהל. בלי מפתח AI (או MAIL_AI=off) — כל שיוך לא חד־משמעי נשאר כהערה לבדיקה.
 */
export async function confirmLayout(ambiguous: LayoutResult["ambiguous"]): Promise<string[]> {
  if (!ambiguous.length) return [];
  const notes = ambiguous.map((a) => `שיוך לא חד־משמעי: "${a.text}" (${a.options.join(" / ")}) — לבדוק לפני הפתיחה`);
  const key = aiKeyPresent();
  if (!key || process.env.MAIL_AI === "off") return notes;
  try {
    const res = await aiFetch(
      {
        model: "grok-4.5",
        temperature: 0,
        max_tokens: 300,
        messages: [
          {
            role: "user",
            content:
              "In a purchase order table, each string below was placed between two columns. For each, answer which column it belongs to, from its options only. " +
              'Reply JSON only: {"answers":["option", ...]} in the same order.\n' +
              JSON.stringify(ambiguous),
          },
        ],
      },
      { signal: AbortSignal.timeout(20000) },
    );
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = body.choices?.[0]?.message?.content ?? "";
    const answers = (JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { answers?: string[] }).answers ?? [];
    return ambiguous.map((a, i) =>
      answers[i] === a.options[0]
        ? `"${a.text}" שויך ל־${a.options[0]} (AI אישר)`
        : `שיוך לא חד־משמעי: "${a.text}" — לפי המיקום ${a.options[0]}, לפי AI ${answers[i] || "לא ידוע"}. לבדוק לפני הפתיחה`,
    );
  } catch {
    return notes;
  }
}

/** הזמנה מ־PDF לפי מיקום הטקסט. null = לא פורמט מוכר (ממשיכים בקריאה הרגילה) */
export async function readOrderLayout(bytes: Uint8Array): Promise<PulledOrder | null> {
  const { pdfTextItems } = await import("./pdf-layout");
  const result = pullCustrLayout(await pdfTextItems(bytes));
  if (!result) return null;
  const notes = await confirmLayout(result.ambiguous);
  return { ...result.order, layoutNotes: [...result.warnings, ...notes] };
}
