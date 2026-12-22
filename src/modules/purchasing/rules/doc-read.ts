/**
 * מודול הרכש, חלק 6: מה ה־AI קרא מתעודת משלוח של ספק או מחשבונית ספק — כללים טהורים (פענוח התשובה והתאמת שורות).
 * בעלים 16.11: "תעודת משלוח ספק + חשבונית ספק יהיו בצילום או סריקה וניתוח אוטומטי וקליטה". הקריאה היא הצעה בלבד:
 * המחסנאי מאשר כמויות, המשרד מאשר חשבונית. ערך שלא נקרא — ריק / 0, לא ניחוש.
 */
import { isValidYmd } from "@/lib/mes/rules/dates";

export type DocReadLine = { code: string; name: string; qty: number; unit: string; price: number; total: number };

export type NoteRead = {
  supplierName: string;
  supplierTaxId: string;
  noteNumber: string;
  date: string;
  orderRefs: string[];
  lines: DocReadLine[];
};

export type InvoiceRead = NoteRead & {
  invoiceNumber: string;
  allocation: string;
  currency: string;
  subtotal: number;
  vat: number;
  total: number;
  noteRefs: string[];
};

const s = (v: unknown, max: number) =>
  (typeof v === "string" || typeof v === "number" ? String(v) : "")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
/** מספר מתוך "1,234.50" / "₪ 12" / 12. לא מספר — 0 */
const n = (v: unknown): number => {
  if (typeof v === "number") return Number.isFinite(v) ? v : 0;
  const t = s(v, 40).replace(/[^\d.,-]/g, "");
  if (!t) return 0;
  const clean = t.includes(".") ? t.replace(/,/g, "") : /,\d{1,2}$/.test(t) ? t.replace(",", ".") : t.replace(/,/g, "");
  const x = Number(clean);
  return Number.isFinite(x) ? x : 0;
};
const DMY = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/;
/** YYYY-MM-DD מתוך תאריך כמו שנכתב בתעודה (גם 17/11/26) */
export function isoDay(v: unknown): string {
  const t = s(v, 20);
  if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10);
  const m = DMY.exec(t);
  if (!m) return "";
  const y = m[3]!.length === 2 ? `20${m[3]}` : m[3]!;
  const d = `${y}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
  // 31/02 — לא תאריך (Date מגלגל לחודש הבא)
  return isValidYmd(d) ? d : "";
}
const list = (v: unknown, max = 10) =>
  (Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,;]/) : [])
    .map((x) => s(x, 30))
    .filter(Boolean)
    .slice(0, max);

/** JSON מתוך תשובת המודל (גם בתוך ```json) */
export function jsonOf(answer: string): Record<string, unknown> {
  const from = answer.indexOf("{");
  const to = answer.lastIndexOf("}");
  if (from < 0 || to <= from) return {};
  try {
    const v = JSON.parse(answer.slice(from, to + 1)) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

const CURRENCY: [RegExp, string][] = [
  [/^(ש"?ח|₪|ils|nis|שקל)/i, 'ש"ח'],
  [/^(\$|usd|דולר)/i, "דולר"],
  [/^(€|eur|אירו|יורו)/i, "אירו"],
  [/^(£|gbp|ליש)/i, "ליש"],
];
export function currencyName(v: unknown): string {
  const t = s(v, 10);
  for (const [re, name] of CURRENCY) if (re.test(t)) return name;
  return t ? t : 'ש"ח';
}

function linesOf(v: unknown): DocReadLine[] {
  return (Array.isArray(v) ? v : [])
    .slice(0, 60)
    .map((x) => {
      const o = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
      return { code: s(o.code ?? o.itemCode, 40), name: s(o.name ?? o.description, 120), qty: n(o.qty), unit: s(o.unit, 10), price: n(o.price ?? o.unitPrice), total: n(o.total ?? o.lineTotal) };
    })
    .filter((l) => (l.code || l.name) && (l.qty > 0 || l.total > 0));
}

export function noteReadAnswer(answer: string): NoteRead {
  const o = jsonOf(answer);
  return {
    supplierName: s(o.supplierName, 80),
    supplierTaxId: s(o.supplierTaxId, 12).replace(/\D/g, ""),
    noteNumber: s(o.noteNumber ?? o.number, 30),
    date: isoDay(o.date),
    orderRefs: list(o.orderRefs),
    lines: linesOf(o.lines),
  };
}

export function invoiceReadAnswer(answer: string): InvoiceRead {
  const o = jsonOf(answer);
  const base = noteReadAnswer(answer);
  return {
    ...base,
    noteNumber: "",
    invoiceNumber: s(o.invoiceNumber ?? o.number, 30),
    allocation: s(o.allocation, 20).replace(/\s/g, ""),
    currency: currencyName(o.currency),
    subtotal: n(o.subtotal),
    vat: n(o.vat),
    total: n(o.total),
    noteRefs: list(o.noteRefs, 30),
  };
}

export const NOTE_PROMPT = `You read a supplier's delivery note (תעודת משלוח) received by a packaging plant in Israel. Hebrew or English.
Answer with ONE JSON object only, no prose. Use "" or 0 when a value is not printed — never guess.
{"supplierName":"the company that issued the note","supplierTaxId":"its ע.מ./ח.פ. digits","noteNumber":"the delivery note number","date":"as printed",
"orderRefs":["our purchase order numbers mentioned (הזמנה / PO / אסמכתא)"],
"lines":[{"code":"item code / מק\\"ט as printed","name":"description","qty":0,"unit":"unit as printed"}]}
Quantities are what was delivered on this note. Keep line order. Skip totals, VAT and empty rows.`;

export const INVOICE_PROMPT = `You read a supplier's tax invoice (חשבונית מס) received by a packaging plant in Israel. Hebrew or English.
Answer with ONE JSON object only, no prose. Use "" or 0 when a value is not printed — never guess.
{"supplierName":"the company that issued the invoice","supplierTaxId":"its ע.מ./ח.פ. digits","invoiceNumber":"the invoice number",
"date":"invoice date as printed","allocation":"מספר הקצאה (allocation number) if printed, digits only","currency":"ILS / USD / EUR as printed",
"subtotal":0,"vat":0,"total":0,
"noteRefs":["delivery note numbers this invoice covers (ת. משלוח / תעודה)"],"orderRefs":["our purchase order numbers mentioned"],
"lines":[{"code":"item code / מק\\"ט","name":"description","qty":0,"unit":"","price":0,"total":0}]}
subtotal = before VAT, vat = the VAT amount, total = to pay. price = unit price before VAT and before discount; total = the line amount.`;

// ───────── התאמת שורה בתעודה / בחשבונית לשורה אצלנו ─────────

const keyOf = (v: string) => v.toUpperCase().replace(/[^A-Z0-9א-ת]/g, "");
const words = (v: string) =>
  new Set(
    v
      .toLowerCase()
      .replace(/[^a-z0-9א-ת]+/g, " ")
      .split(" ")
      .filter((w) => w.length > 1),
  );

/** עד כמה שורה במסמך מתאימה לפריט: 1 — אותו מק"ט; אחר כך חפיפת מילים בשם (0–0.9) */
export function itemScore(doc: { code: string; name: string }, item: { itemKey: string; itemName: string }): number {
  const a = keyOf(doc.code);
  const k = keyOf(item.itemKey);
  if (a && k && (a === k || (k.length >= 4 && a.includes(k)) || (a.length >= 4 && k.includes(a)))) return 1;
  const nameKey = keyOf(doc.name);
  if (k.length >= 4 && nameKey.includes(k)) return 0.95;
  const x = words(`${doc.code} ${doc.name}`);
  const y = words(item.itemName);
  if (!x.size || !y.size) return 0;
  let hit = 0;
  for (const w of y) if (x.has(w)) hit++;
  return Math.min(0.9, hit / Math.min(x.size, y.size));
}

export const MATCH_MIN = 0.5;

/**
 * כל שורה במסמך → הפריט המתאים ביותר (כל פריט פעם אחת, הציון הגבוה קודם). מה שלא הותאם — extra.
 */
export function matchLines<T extends { itemKey: string; itemName: string }>(docLines: DocReadLine[], items: T[]): { pairs: { doc: DocReadLine; item: T; score: number }[]; extra: DocReadLine[] } {
  const cand: { d: number; i: number; score: number }[] = [];
  docLines.forEach((doc, d) =>
    items.forEach((item, i) => {
      const score = itemScore(doc, item);
      if (score >= MATCH_MIN) cand.push({ d, i, score });
    }),
  );
  cand.sort((a, b) => b.score - a.score || a.d - b.d || a.i - b.i);
  const usedD = new Set<number>();
  const usedI = new Set<number>();
  const pairs: { doc: DocReadLine; item: T; score: number }[] = [];
  for (const c of cand) {
    if (usedD.has(c.d) || usedI.has(c.i)) continue;
    usedD.add(c.d);
    usedI.add(c.i);
    pairs.push({ doc: docLines[c.d]!, item: items[c.i]!, score: c.score });
  }
  return { pairs, extra: docLines.filter((_, d) => !usedD.has(d)) };
}

/** מילים שלא מבדילות בין ספקים ("לקוח לה הצפון" ו"ג.ר אריזות" הם לא אותו ספק) */
const COMMON = new Set(["אריזות", "אריזה", "תעשיות", "תעשייה", "שיווק", "פתרונות", "חברת", "חברה", "בעמ", "בע", "ltd", "limited", "inc", "co"]);
/** שם ספק → מילים: ראשי תיבות מתחברים ("ג.ר." → "גר"), בלי בע"מ ובלי מילים כלליות */
function supplierWords(v: string): Set<string> {
  const t = v
    .replace(/בע"?מ|ltd\.?|limited|inc\.?/gi, " ")
    .replace(/(^|[\s(])((?:[א-תA-Za-z]\.){1,3}[א-תA-Za-z]?\.?)(?=[\s)]|$)/g, (_all, pre: string, initials: string) => `${pre}${initials.replace(/\./g, "")}`);
  return new Set([...words(t)].filter((w) => !COMMON.has(w)));
}

/** אותו ספק? לפי ע.מ. אם יש לשניהם, אחרת חפיפת מילים בשם (ראשי תיבות נחשבים, מילים כלליות לא) */
export function sameSupplier(read: { supplierName: string; supplierTaxId: string }, known: { name: string; taxId?: string }): boolean | null {
  if (read.supplierTaxId && known.taxId) return read.supplierTaxId === known.taxId.replace(/\D/g, "");
  if (!read.supplierName || !known.name) return null;
  const x = supplierWords(read.supplierName);
  const y = supplierWords(known.name);
  if (!x.size || !y.size) return null;
  let hit = 0;
  for (const w of x) if (y.has(w)) hit++;
  return hit / Math.min(x.size, y.size) >= 0.5;
}

/** מספר מסמך להשוואה: ספרות בלבד בלי אפסים מובילים ("ת.מ. 005512" = "5512") */
export const docNo = (v: string | number | null | undefined) => String(v ?? "").replace(/\D/g, "").replace(/^0+/, "");
