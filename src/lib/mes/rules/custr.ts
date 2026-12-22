/**
 * נוהל קבוע — הזמנות רכש של custr (custr International, @custr.com), כפי שנקבע מול המשתמש (13.10.2026, PO# 154030):
 *
 * • מק״ט — מספר ה־PCX# בלי "PCX#": "PCX# 254866-524191" → 254866-524191 (גם כשנכתב עם "/" — 310700/648894).
 * • פרטים — המק״ט של custr מעמודת custr ITEM: 540XX6700004489.99 (או SBBSBS-6700005973.99-A001).
 * • תיאור — עמודת DESCRIPTION (ואם ריקה — מה שבעמודת custr ITEM אחרי המק״ט שלהם), בלי IM#… ובלי מספר ה־PCX,
 *   ותג המותג שבתחילתו (NikeTag) עובר לסוף: "NikeTag IM#254866 SX7676 CONTENT HANGTAG" → "SX7676 CONTENT HANGTAG NikeTag".
 * • מספר ה־PCX# לא נשאר באסמכתה (הוא המק״ט). כמה שורות — לכל שורה ה־PCX# שלה (מהשורה, או לפי הסדר באסמכתה).
 * • מק״ט שנכתב עם רווח באמצע ("540XX 6700004447.99", PO# 154157) הוא מק״ט אחד.
 * • המחירים בדולרים: custr הוא לקוח חו״ל (currency: USD בכל מסלול קליטה).
 *
 * חל בכל מסלול קליטה (פריסת הקובץ, AI, מייל) — אחרי הקריאה. פעולה חוזרת לא משנה שוב (מה שכבר סודר נשאר).
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";

/** מק״ט של custr: 540XX6700004489.99, SBBSBS-6700005973.99-A001 */
const CUSTR_CODE = /\b[A-Z0-9]{3,}(?:-[A-Z0-9]+)*?\d{6,}\.\d{2}(?:-[A-Z0-9]+)?\b/i;

export function isCustr(o: { customer?: string; email?: string }): boolean {
  return /r-?pac/i.test(o.customer ?? "") || /@custr\.com/i.test(o.email ?? "");
}

/** כל מספרי ה־PCX# בטקסט, בכתיב אחיד (מקף) */
export function pcxNumbers(text: string): string[] {
  return [...String(text ?? "").matchAll(/PCX#\s*(\d+)\s*[-/]\s*(\d+)/gi)].map((m) => `${m[1]}-${m[2]}`);
}

/** התיאור לפי הנוהל: בלי IM# ובלי מספר ה־PCX, ותג המותג מהתחלה לסוף */
export function custrDescription(text: string, pcx: string): string {
  const [a, b] = pcx.split("-");
  const pcxAny = a && b ? new RegExp(`(?:PCX#\\s*)?${a}\\s*[-/]\\s*${b}`, "gi") : /$^/;
  const words = String(text ?? "")
    .replace(pcxAny, " ")
    .replace(/\bIM#\s*\S+/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  // תג המותג (NikeTag, AdidasTag…) בתחילת התיאור — לסוף
  if (words.length > 1 && /^[A-Za-z]+Tag$/.test(words[0]!)) words.push(words.shift()!);
  return words.join(" ");
}

/** "540XX 6700004447.99" → "540XX6700004447.99" */
const joinCode = (text: string) => String(text ?? "").replace(/\b([A-Z0-9]*XX)\s+(\d{6,}\.\d{2})\b/gi, "$1$2");

function custrLine(raw: PulledLine, pcx: string): PulledLine {
  const line = { ...raw, itemCode: joinCode(raw.itemCode), description: joinCode(raw.description), details: joinCode(raw.details) };
  const all = [line.itemCode, line.description, line.details].join(" ");
  // המק״ט של custr: הארוך מבין מה שנמצא (מודל שקיצר את המק״ט — הגרסה המלאה מהשדות האחרים)
  const codes = [line.itemCode, line.description, line.details].map((s) => s.match(CUSTR_CODE)?.[0] ?? "").filter(Boolean);
  const code = codes.sort((x, y) => y.length - x.length)[0] ?? "";
  // התיאור: עמודת DESCRIPTION (בפריסה — details), ואם אין בה מלל — מה שבעמודת custr ITEM אחרי המק״ט
  const strip = (s: string) => String(s ?? "").replace(code, " ").replace(/\s+/g, " ").trim();
  const hasWords = (s: string) => /[A-Za-z]{3,}/.test(custrDescription(strip(s), pcx));
  const source = hasWords(line.details) ? strip(line.details) : hasWords(line.description) ? strip(line.description) : strip(all);
  return { ...line, itemCode: pcx, description: custrDescription(source, pcx) || line.description, details: code || line.details };
}

/** הנוהל על הזמנה שנקראה. לא custr, או בלי PCX# — בלי שינוי */
export function normalizeCustr(order: PulledOrder): PulledOrder {
  if (!isCustr(order)) return order;
  if (!order.lines.length) return order.currency ? order : { ...order, currency: "USD" };
  const refs = pcxNumbers(order.reference ?? "");
  const used = new Set<string>();
  const lines = order.lines.map((line, i) => {
    const own = pcxNumbers(`${line.details} ${line.description}`)[0];
    const pcx = own ?? (refs.length === order.lines.length ? refs[i] : refs.length === 1 && order.lines.length === 1 ? refs[0] : undefined);
    if (!pcx) return line;
    used.add(pcx);
    return custrLine(line, pcx);
  });
  if (!used.size) return { ...order, currency: order.currency || "USD" };
  // ה־PCX# הוא המק״ט — לא נשאר באסמכתה
  const reference = (order.reference ?? "")
    .split(/\s*·\s*/)
    .filter((r) => !pcxNumbers(r).some((p) => used.has(p)))
    .join(" · ");
  return { ...order, lines, reference, currency: order.currency || "USD" };
}
