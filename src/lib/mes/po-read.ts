/** חילוץ שורות מהזמנת רכש: מק״ט, תיאור, כמות ומחיר מתוך טקסט של PDF. */
import { linesCheck, type LinesCheck } from "@/lib/mes/rules/po-complete";
import { cleanUnitPrice, unitPriceOf } from "@/lib/mes/rules/unit-price";
import { foundRefs } from "@/lib/mes/rules/po-refs";
import { deliveryDateInText } from "@/lib/mes/rules/doc-due";
import { specLinesFromText } from "@/lib/mes/rules/po-spec";
import { foundTotals, type DocTotals, type TotalsCheck } from "@/lib/mes/rules/po-totals";
import type { ReadBy } from "@/lib/mes/po-templates/types";

export type PulledLine = {
  itemCode: string;
  barcode: string;
  description: string;
  qty: string;
  unitPrice: string;
  due: string;
  details: string;
  /**
   * שורה אחת אצלנו שנבנתה בקריאה מכמה שורות במסמך, לפי הכלל של הלקוח: הפירוט המקורי של הלקוח, במילים. נשמר ב־spec.mergedFrom
   * כמו באיחוד ידני. לקוח א: הדפסה + גימור (בעלים D2) · לקוח ג: מוצר + שירות (D3) · לקוח ב: שורות רכיבים.
   */
  mergedFrom?: string;
  /** השורות המקוריות של השורה המאוחדת, כמו שהן במסמך — לביטול האיחוד במסך ההזמנה */
  mergedLines?: PulledLine[];
  /** ההזמנה של הלקוח של הלקוח בשורה הזו (לקוח א "הז. של לקוח") — rules/po-refs.ts */
  customerPo?: string;
  /** מפרט שנקרא מהמסמך לשורה הזו (rules/po-spec): מידות, חומר, גיליון, מבלט, אריזה — רק מה שכתוב */
  spec?: Record<string, string>;
  /** חומר עזר: שורת מבלט בהזמנת לקוח עוברת ל־SH03 עם הסימון הזה (rules/die-line.ts); מסך ההזמנה מציג אותה כחומר עזר */
  aux?: boolean;
  /** יחידת הכמות כמו שכתובה בשורה: יחידות / גיליונות / אלפים / גלילים. חסר = יחידות */
  unit?: "units" | "sheets" | "thousand" | "rolls";
  /** המחיר הוא ל־1 או ל־1,000. חסר = ל־1 */
  priceUnit?: 1 | 1000;
  /** סה״כ השורה כמו שמודפס במסמך */
  lineTotal?: string;
  /** המק״ט של הלקוח לפריט, כשהמסמך נותן גם מק״ט שלנו */
  customerItemCode?: string;
  /** The item code came from the customer's item memory (rules/intake-item-memory.ts): was — what the reader gave; by — which key matched */
  memory?: { was: string; by: "code" | "desc"; /** learned lately and kept fewer than three times: marked strongly on the draft */ trial?: boolean };
  /**
   * Fields the index filled from what the office saved before for this item (rules/intake-item-memory.ts, INTAKE-E step 3): the line's
   * spec keys (die, material…), "details", "unitPrice" — only ones the read left empty. order / at — the order that confirmed them last;
   * count — how many saves in a row confirmed them; trial — fewer than three. Shown on the draft as "from history"
   */
  history?: { fields: string[]; by: "code" | "desc"; count: number; order: string; at: string; trial?: boolean };
};

export type PulledOrder = {
  customer: string;
  taxId: string;
  contact: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  orderNo: string;
  openedOn: string;
  dueDate: string;
  supplierNo: string;
  docTitle: string;
  endCustomer: string;
  notes: string;
  lines: PulledLine[];
  shipToName: string;
  shipToContact: string;
  shipToAddress: string;
  shipToCity: string;
  shipToPhone: string;
  /** איסוף עצמי: המסמך / המייל אומרים שהלקוח אוסף (rules/delivery-method.ts). חסר = משלוח; המנהל יכול לשנות בטופס */
  deliveryMethod?: "delivery" | "pickup";
  supplierContact: string;
  supplierEmail: string;
  registryNote: string;
  /** הזמנה מחו״ל: בלי תרגום, בלי בדיקות חברה ישראלית (ח.פ., רשם, שם בעברית) ובלי מע״מ */
  foreign?: boolean;
  /** מטבע המסמך (USD, EUR, GBP). custr: דולרים */
  currency?: string;
  /** הסכומים שבתחתית המסמך (לפני מע״מ / מע״מ / לתשלום), כמו שנקראו — לבדיקת הסכומים (rules/po-totals.ts) */
  docTotals?: DocTotals;
  /** סכום השורות מול המסמך: ok = false הוא פער מעל 0.5% (תג אדום במסך האישורים) */
  totalsCheck?: TotalsCheck;
  /** כל השורות של המסמך נקלטו? ok = false — חסרות שורות (rules/po-complete.ts): הערה, תג אדום, והאישור מבקש אישור מפורש */
  linesCheck?: LinesCheck;
  /** מספר הזמנה של הלקוח של הלקוח (CUSTOMER PO# בהזמנת custr) */
  customerPo?: string;
  /** אסמכתאות מהמסמך (למשל PCX#), לא תיאור */
  reference?: string;
  /** מי קרא את ההזמנה (תבנית / טקסט / AI) ומה אמרו הבדיקות — po-templates */
  readBy?: ReadBy;
  /**
   * שדות שכלל שנלמד מתיקוני המשרד קבע (rules/intake-rules.ts, שלב B): איזה כלל, מה נקרא במקור ומה הכלל שם. shadow — הכלל רק נרשם,
   * השדה לא שונה. מוצג על ההצעה ובטופס ("נלמד מההזמנה הקודמת" / "לפי כלל"), ובשמירה נמדד מול מה שנשמר
   */
  learned?: import("@/lib/mes/rules/intake-rules").LearnedMark[];
  /** לפי ה־AI המסמך אינו הזמנה של לקוח: our_purchase_order (הזמנה שלנו לספק) / supplier_document / not_order */
  docType?: string;
  /**
   * הקורא אמר שהמסמך אינו הזמנה של לקוח, והשורות שנקראו נשמרו בכל זאת (22.11.2026, דורון 5067): הסיבה במילים. מוצג כהערה
   * בתור ובמסך ההזמנה; אדם מחליט.
   */
  docTypeWarning?: string;
  /**
   * אי־הסכמה בין השער (אמר "הזמנה של לקוח") לקורא (אמר שלא): מה אמר הקורא, באיזה מודל נקרא שוב ומה הוא אמר, ואיזו קריאה נשארה.
   * confirmed — גם הקריאה החוזרת אמרה שזו לא הזמנה של לקוח.
   */
  disagreement?: { reader: string; reread: string; rereadSaid: string; kept: "first" | "reread"; confirmed: boolean };
  /** שיוך לפי מיקום שלא היה חד־משמעי — מוצג למנהל בתור האישורים */
  layoutNotes?: string[];
  /** הוראות לתחנות שכבר מוינו (הוראות מגוף המייל, xAI) — ממלאות את התחנות במסך ההזמנה */
  stationNotes?: { centerId: string; text: string }[];
  /** sha256 of the file's bytes the read came from (order-read.server.ts): the same file is read once (mail/read-cache.server.ts). Missing — a mail body, or a read from before */
  fileSha256?: string;
  /** Item memory in shadow mode (rules/intake-item-memory.ts): the lines it would have filled. Recorded only; no line is changed */
  memoryShadow?: { line: number; was: string; itemCode: string; by: "code" | "desc"; trial?: boolean }[];
  /** The index in shadow mode: what it would have filled. Recorded only */
  historyShadow?: import("@/lib/mes/rules/intake-item-memory").HistoryFill[];
  /** sha256 of the file's text layer (mail/fingerprint.ts textKey): the same document in other bytes is read once too. Missing — a scan, a mail body, or a read from before */
  fileTextSha?: string;
  /** How many lines the index / memory filled and how many the reader alone gave, and whether a model read it (INTAKE-E step 3, the measure) */
  indexStats?: { lines: number; fromIndex: number; fromReader: number; ai: boolean; /** the index completed a file read, so no model was called */ aiSkipped?: boolean };
};

const OWN_NAME = /אות\s*הזהב|הזהב\s*תעשי|gold[\s-]*letter/i;
const OWN_PLACE = /דגניה|נתניה|13166|42378|שכטרמן/;
const OWN_PHONES = new Set(["095550010", "095550011", "0580000004", "0580000005", "0580000001", "519000038"]);
const OWN_TAX = new Set(["519000038"]);
const HEB = /[\u0590-\u05FF]/;

function isOurs(value: string): boolean {
  return OWN_NAME.test(value);
}

function oursRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  for (const match of text.matchAll(/אות\s*הזהב|הזהב\s*תעשי|gold[\s-]*letter/gi)) {
    const at = match.index ?? 0;
    ranges.push([Math.max(0, at - 80), Math.min(text.length, at + (match[0]?.length ?? 0) + 220)]);
  }
  return ranges;
}

function inOurs(text: string, index: number): boolean {
  return oursRanges(text).some(([from, to]) => index >= from && index < to);
}

function ownSlice(text: string): string {
  const start = text.search(/לכבוד\s*:?/);
  if (start < 0) return "";
  const rest = text.slice(start, start + 700);
  const end = rest.search(/הזמנת רכש|הזמנת טובין|Purchase Order/i);
  return end > 0 ? rest.slice(0, end) : rest.slice(0, 400);
}

function ownPhoneSet(text: string): Set<string> {
  const phones = new Set(OWN_PHONES);
  const slices = [ownSlice(text)];
  for (const match of text.matchAll(/לידי:\s*[^\n]*/g)) {
    const at = match.index ?? 0;
    const around = text.slice(Math.max(0, at - 80), at + 220);
    if (/אות\s*הזהב|לכבוד|gold[\s-]*letter/i.test(around)) slices.push(match[0] ?? "");
  }
  for (const slice of slices) {
    for (const match of slice.matchAll(/0\d{1,2}-?\d{6,7}/g)) phones.add(phoneDigits(match[0] ?? ""));
  }
  for (const match of text.matchAll(/0\d{1,2}-?\d{6,7}/g)) {
    if (inOurs(text, match.index ?? 0)) phones.add(phoneDigits(match[0] ?? ""));
  }
  return phones;
}

function hebrewPerson(raw: string): string {
  const words = raw
    .replace(/[^\u0590-\u05FF\s]/g, " ")
    .split(/\s+/)
    .filter((word) => word.length > 1 && !/^(מנהל|מנהלת|המחסנים|רכש|נייד|טלפון|פקס)$/.test(word));
  return words.slice(0, 3).join(" ");
}

function phoneNear(text: string, index: number, blocked: Set<string>): string {
  const window = text.slice(index, index + 220);
  const labeled = window.match(/(0\d{1,2}-?\d{6,7})\s*[:：]?\s*נייד/)?.[1] ?? window.match(/נייד\s*[:：]?\s*(0\d{1,2}-?\d{6,7})/)?.[1] ?? "";
  if (labeled && !blocked.has(phoneDigits(labeled))) return labeled;
  const any = [...window.matchAll(/0\d{1,2}-?\d{6,7}/g)].map((item) => item[0]).find((item) => !blocked.has(phoneDigits(item)));
  return any ?? "";
}

/** איש קשר של הלקוח. מי שמתאם קבלה במחסן שייך לאספקה, לא להזמנה. */
function partyContact(text: string, skipName = ""): { contact: string; phone: string } {
  const blocked = ownPhoneSet(text);
  const own = ownSlice(text);
  const candidates: { name: string; at: number }[] = [];
  const push = (name: string, at: number) => {
    if (inOurs(text, at)) return;
    const person = hebrewPerson(name);
    if (person.split(" ").length < 2 && !/[A-Z]/.test(name)) {
      if (person.length < 2) return;
    }
    const cleanName = /[A-Za-z]/.test(name) && !HEB.test(name) ? name.replace(/\s+/g, " ").trim() : person;
    if (!cleanName || isOurs(cleanName)) return;
    candidates.push({ name: cleanName, at });
  };
  for (const match of text.matchAll(/(?:איש קשר|לתיאום)\s*[:：]\s*([^\n]{2,40})/g)) {
    push(match[1] ?? "", match.index ?? 0);
  }
  for (const match of text.matchAll(/([\u0590-\u05FF]{2,}(?:\s+[\u0590-\u05FF]{2,})?)\s*\n\s*מנהל(?:ת)?(?:\s+רכש)?/g)) {
    push(match[1] ?? "", match.index ?? 0);
  }
  for (const match of text.matchAll(/בברכה,?\s*([\u0590-\u05FF]{2,}(?:\s+[\u0590-\u05FF]{2,})?)/g)) {
    push(match[1] ?? "", match.index ?? 0);
  }
  for (const match of text.matchAll(/([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s*\n\s*CEO/g)) {
    push(match[1] ?? "", match.index ?? 0);
  }
  for (const match of text.matchAll(/לידי:\s*([^\n]{2,40})/g)) {
    const at = match.index ?? 0;
    const around = text.slice(Math.max(0, at - 80), at + 220);
    if (own && at >= text.indexOf(own) && at < text.indexOf(own) + own.length) continue;
    if (/אות\s*הזהב|לכבוד|gold[\s-]*letter/i.test(around)) continue;
    push(match[1] ?? "", at);
  }
  const chosen = candidates.find((item) => item.name !== skipName);
  if (!chosen) return { contact: "", phone: "" };
  return { contact: chosen.name, phone: phoneNear(text, chosen.at, blocked) };
}

function pullShipContact(text: string): { name: string; phone: string } {
  const blocked = ownPhoneSet(text);
  const patterns = [
    /מנהל(?:ת)?\s+המחסנים\s*[:：]\s*([^\n]{2,40})/,
    /איש קשר\s+(?:לאספקה|במחסן|בקבלה|באתר|למשלוח)\s*[:：]\s*([^\n]{2,40})/,
    /בתיאום עם\s+([\u0590-\u05FF]{2,}(?:\s+[\u0590-\u05FF]{2,}){0,2})/,
  ];
  for (const pattern of patterns) {
    const match = text.match(pattern);
    if (!match || inOurs(text, match.index ?? 0)) continue;
    const name = hebrewPerson(match[1] ?? "");
    if (!name || isOurs(name)) continue;
    return { name, phone: phoneNear(text, match.index ?? 0, blocked) };
  }
  return { name: "", phone: "" };
}

function isOwnPlace(line: string): boolean {
  return OWN_PLACE.test(line);
}

function first(text: string, pattern: RegExp): string {
  return text.match(pattern)?.[1]?.trim() ?? "";
}

function phoneDigits(value: string): string {
  return value.replace(/\D/g, "");
}

function pullRemarks(text: string): string[] {
  const out: string[] = [];
  const push = (value: string) => {
    const line = value.replace(/\s+/g, " ").trim();
    if (line.length > 6 && !out.includes(line) && !isOurs(line) && !/תנאי תשלום|payment terms/i.test(line)) out.push(line);
  };
  const safety = text.match(/ציוד מגן אישי[\s\S]{0,180}?חובה\s*!*/);
  if (safety) push(safety[0]);
  const attached = text.split(/מצורפת הזמנת רכש\.?\s*/)[1] ?? "";
  if (attached) {
    for (const chunk of attached.split(/(?:^|\n)\s*(?=\d{1,2}\.\s)/)) {
      push(chunk.replace(/^\d+\.\s*/, "").split(/מע"מ\s*%|נדרש ש|הופק ע/)[0] ?? "");
    }
  }
  const standard = text.match(/נדרש ש[\s\S]{0,180}/);
  if (standard) push(standard[0].split(/הופק ע/)[0] ?? "");
  const legacy = (text.split(/הערות להזמנה\s*:/)[1] ?? "").split(/נא לאשר|בברכה|הופק /)[0] ?? "";
  if (legacy.trim()) push(legacy);
  const packed = text.match(/(?:^|[^\d])([1-9])\s*\/\s*(\d{3,4})(?!\s*\/|\d)/);
  if (packed) push(`אריזה ${packed[1]}/${packed[2]}`);
  const foreign = text.split(/Remarks:\s*/i)[1] ?? "";
  if (foreign) {
    const before = text.split(/Payment Terms:?/i)[1]?.split(/Remarks:/i)[0] ?? "";
    for (const line of before.split("\n")) {
      if (HEB.test(line) && !/^NIS\b/i.test(line)) push(line);
    }
    const shipping = foreign.match(/SHIPPING METHOD:[\s\S]{0,260}/i)?.[0]?.split(/NIS\s|Total Due/i)[0] ?? "";
    push(shipping);
  }
  pullInstructions(text, push);
  return out;
}

function clean(text: string): string {
  return text.replace(/[\u200e\u200f]/g, "").replace(/\r/g, "");
}

function rows(text: string): string[] {
  return clean(text)
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

function pullInstructions(text: string, push: (value: string) => void) {
  let block = "";
  const flush = () => {
    if (block) push(block);
    block = "";
  };
  for (const line of rows(text)) {
    if (/תנאי תשלום|payment terms/i.test(line)) {
      flush();
      continue;
    }
    if (/די\.פי\.אל|נדז['׳]?דה|בברכה|^\*\*/.test(line)) {
      flush();
      continue;
    }
    if (/^(נא\s|יש\s+ל|בכל\s+שינוי)/.test(line)) {
      flush();
      block = line;
      continue;
    }
    if (!block || line.length > 90) {
      flush();
      continue;
    }
    block = `${block} ${line}`;
  }
  flush();
}

function iso(day: string, month: string, year: string): string {
  const y = year.length === 2 ? `20${year}` : year;
  return `${y}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
}

function digits(raw: string): string {
  const n = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(n) || n <= 0) return "";
  return String(Math.round(n));
}

function money(raw: string): string {
  const n = Number(raw.replace(/,/g, ""));
  if (!Number.isFinite(n) || n < 0) return "";
  // המחיר כמו שהוא במסמך, עד 6 ספרות (rules/unit-price). עד 18.11 נחתך ל־3: 0.0872 נקרא 0.087, והסכום של הלקוח זז
  return cleanUnitPrice(n);
}

function buyerFromBody(text: string): string {
  const skip = /^(מספר|ספק|הזמנה|זה|את|של|על|מול|לפני)$/;
  const hits = [...text.matchAll(/רכש\s+([\u0590-\u05FF]{2,20})/g)].map((item) => item[1] ?? "");
  const named = hits.find((item) => item && !skip.test(item) && !isOurs(item));
  if (named) return named;
  if (/דאלאס|dalas\.co\.il/i.test(text)) return "דאלאס";
  return "";
}

function customerEmail(text: string): string {
  for (const match of text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) {
    const tidy = match[0].match(/[A-Z0-9._%+-]+@(?:[A-Z0-9-]+\.)+(?:co\.il|com|net|org|info|biz)/i)?.[0] ?? "";
    if (!tidy || isOurs(tidy) || inOurs(text, match.index ?? 0)) continue;
    return tidy;
  }
  return "";
}

function englishBuyer(text: string): string {
  for (const match of text.matchAll(/\b([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){1,5}\s+Ltd\.?)\b/g)) {
    const name = (match[1] ?? "").trim();
    if (name && !isOurs(name) && !inOurs(text, match.index ?? 0)) return name;
  }
  return "";
}

function customerPhone(text: string, blocked = ownPhoneSet(text)): string {
  const labeled =
    first(text, /(0\d{1,2}-?\d{6,7})\s*[:：]?\s*נייד/) ||
    first(text, /נייד\s*[:：]?\s*(0\d{1,2}-?\d{6,7})/) ||
    first(text, /(0\d{1,2}-?\d{6,7})\s*[:：]?\s*טלפון/) ||
    first(text, /טל\.?\s*(0\d{1,2}-?\d{6,7})/);
  const all = [...text.matchAll(/0\d{1,2}-?\d{6,7}/g)].map((item) => item[0]);
  const pick = [labeled, ...all].find((item) => item && !blocked.has(phoneDigits(item)) && !inOurs(text, text.indexOf(item)));
  return pick ?? "";
}

/**
 * שורה שאינה שם של לקוח: כותרת של מייל מועבר ("נושא:", "מאת: … <כתובת>"), כתובת מייל, ותווית המחסן של חשבשבת ("1 מחסן")
 */
const NOT_A_NAME = /^(?:נושא|מאת|אל|עותק|נשלח|from|to|cc|subject|sent|date)\s*:|@|^\d*\s*מחסן(?:\s|$)/i;

/**
 * סוגריים הפוכים מטקסט PDF בעברית (סדר חזותי): "פילמטכניקה )1987( בע"מ" → "פילמטכניקה (1987) בע"מ".
 * רק כשכל הסוגריים בשורה הפוכים — סוגריים תקינים לא נוגעים.
 */
export function fixMirroredParens(value: string): string {
  const s = String(value ?? "");
  if (!/\)[^()]*\(/.test(s) || /\([^()]*\)/.test(s.replace(/\)([^()]*)\(/g, ""))) return s;
  return s.replace(/\)([^()]*)\(/g, "($1)");
}

function keepCustomer(value: string): string {
  const cleanValue = fixMirroredParens(value.trim());
  if (!cleanValue || isOurs(cleanValue) || isOwnPlace(cleanValue) || NOT_A_NAME.test(cleanValue)) return "";
  return cleanValue;
}

export function pullPurchaseOrder(raw: string): PulledOrder {
  const foreign = custrWithoutLayout(clean(raw));
  if (foreign) return foreign;
  const text = clean(raw);
  const lines = rows(text);
  const honor = lines.findIndex((line) => line.startsWith("לכבוד"));
  const header = honor > 0 ? lines.slice(0, honor) : lines.slice(0, 18);
  const headerText = header.join("\n");
  const company = keepCustomer(
    header.find((line) => HEB.test(line) && /בע["״']?מ|שותפות|חברת /.test(line) && !isOurs(line) && !NOT_A_NAME.test(line)) ??
      (buyerFromBody(text) ||
        englishBuyer(text) ||
        header.find(
          (line) =>
            HEB.test(line) &&
            !isOurs(line) &&
            !NOT_A_NAME.test(line) &&
            line.length > 3 &&
            line.length < 80 &&
            !/^(טל|פקס|נייד|מדווח|מספר|הזמנ|לידי|תאריך|כתובת|עוסק|מס\.|e-mail|web|מקור|contact|tel)/i.test(line),
        ) ||
        ""),
  );
  const at = header.indexOf(company);
  const afterCompany = at >= 0 ? header.slice(at + 1) : [];
  const address = keepCustomer(
    afterCompany.find(
      (line) =>
        HEB.test(line) &&
        !isOurs(line) &&
        !isOwnPlace(line) &&
        (/\d/.test(line) || line.includes("ת.ד")) &&
        !/עוסק|מספר|מדווח|הזמנת|לידי|תאריך|מע"מ/.test(line),
    ) ?? "",
  );
  const cityLine =
    afterCompany.find((line) => /^\d{5,7}\s+[\u0590-\u05FF]/.test(line) && !isOwnPlace(line) && !isOurs(line)) ?? "";
  const email = customerEmail(text);
  const shipPerson = pullShipContact(text);
  const blocked = ownPhoneSet(text);
  if (shipPerson.phone) blocked.add(phoneDigits(shipPerson.phone));
  const party = partyContact(text, shipPerson.name);
  const phone = party.phone || customerPhone(headerText, blocked) || customerPhone(text, blocked);
  const taxRaw =
    first(headerText, /עוסק(?:\s+מורשה)?\s*[:：]?\s*(\d{9})/) ||
    first(headerText, /באיחוד עוסקים\s*[:：]?\s*(\d{9})/);
  const taxId = OWN_TAX.has(taxRaw) ? "" : taxRaw;
  const orderNo = (
    first(text, /הזמנת רכש מספר\s*([A-Z0-9/-]+)/i) ||
    first(text, /הזמנת טובין מספר\s+([0-9/]+)/) ||
    first(text, /\b(PO\d{5,})\b/i) ||
    first(text, /\b(UDO\d{5,})\b/i) ||
    first(text, /(\d{4,})\s*Purchase Order No/i) ||
    first(text, /Purchase Order No\.?\s*(\d{4,})/i)
  ).replace(/\s*-\s*אושרה.*/, "");
  const opened =
    text.match(/תאריך הזמנה:\s*(\d{1,2})[./](\d{1,2})[./](\d{2,4})/) ||
    text.match(/תאריך:\s*(\d{1,2})[./](\d{1,2})[./](\d{2,4})/) ||
    text.match(/(\d{1,2})[./](\d{1,2})[./](\d{4})\s*תאריך/) ||
    // באנגלית (Custt 31348): "Date 05/08/26", או הערך לפני התווית "05/08/26Date" — לא "Delivery Date"
    text.match(/(?<!Delivery\s*)\bDate:?[ \t]*(\d{1,2})[./](\d{1,2})[./](\d{2,4})/) ||
    text.match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})[ \t]*Date\b/);
  const openedOn = opened ? iso(opened[1] ?? "", opened[2] ?? "", opened[3] ?? "") : "";
  // תאריך האספקה שבראש המסמך. קודם התווית והתאריך באותה שורה, בכל כתיב ("ת. אספקה: 18/11/26" — rules/doc-due.ts). אחר כך
  // שני הכתיבים הישנים, שעוברים גם שורה (תווית בשורה אחת והתאריך בבאה) — אבל לא תאריך ההזמנה עצמו: "תאריך: 15/11/26" ומתחתיו
  // "ת. אספקה: 18/11/26" נקרא כאן כ־"15/11/26 … ת. אספקה", יצא שווה לתאריך ההזמנה, נזרק — וההזמנה קיבלה פתיחה + 20 ימי עבודה
  // (בעלים 18.11: לקוח ג 26/00082, לקוח ד 26/00105)
  const dueLabel = deliveryDateInText(text, openedOn);
  const dueOld = [/תאריך אספקה\s*(\d{1,2})[./](\d{1,2})[./](\d{2,4})/g, /(\d{1,2})[./](\d{1,2})[./](\d{2,4})\s*(?:ת\.?\s*אספקה|אספקה)/g]
    .flatMap((pattern) => [...text.matchAll(pattern)].map((m) => iso(m[1] ?? "", m[2] ?? "", m[3] ?? "")));
  const due = dueLabel || dueOld.find((date) => date !== openedOn) || dueOld[0] || "";
  const supplierNo =
    first(text, /מספר ספק\s*[:：]?\s*(\d{4,})/) ||
    first(text, /מס['׳.]?\s*ספק\s*[:：]?\s*(\d{4,})/) ||
    first(text, /(\d{4,})\s*[:：]?\s*מס['׳.]?\s*ספק/) ||
    first(text, /(\d{4,7})\s*Sup Code/i) ||
    first(text, /Sup Code:\s*(\d{4,7})/i) ||
    first(text, /תאריך:\s*\d{1,2}[./]\d{1,2}[./]\d{2,4}\s+(\d{5,7})\b/);
  const contact = keepCustomer(
    party.contact ||
      first(text, /הופק ע["״']?י:\s*([\u0590-\u05FF]+(?:\s+[\u0590-\u05FF]+){0,2})/).replace(/\s+דף.*$/, "").trim(),
  );
  const title = header.find((line) => HEB.test(line) && line.includes(" - ") && line !== company && !isOurs(line)) ?? "";
  const endCustomer = keepCustomer(first(text, /לקוח\s*-\s*([^\n]+)/).replace(/\s+$/, ""));
  const remarks = pullRemarks(text);
  const legacy = (text.split(/הערות להזמנה\s*:/)[1] ?? "")
    .split(/נא לאשר|בברכה|הופק באמצעות|הופק ע/)[0]
    ?.replace(/\s+/g, " ")
    .trim() ?? "";
  const delivery = pullDelivery(text, company);
  const billing = pullBilling(text, company);
  const ourRole = pullOurRole(text);
  // שורת מפרט שמודפסת מתחת לשורת הפריט ("DP400-W+PE KRAFTBACK") נכנסת לפרטים של השורה (rules/po-spec.ts)
  const pulledLines = specLinesFromText(pullLines(text), text);
  const firstDue = pulledLines.find((line) => line.due)?.due ?? "";
  const notes = [...remarks, !remarks.length ? legacy : ""]
    .filter((line) => line && !isOurs(line) && !/תנאי תשלום|payment terms/i.test(line))
    .join("\n")
    .slice(0, 3500);

  const counted = linesCheck(pulledLines.length, text);
  return {
    customer: company,
    taxId,
    contact,
    phone,
    email,
    address: address || billing.address,
    city: keepCustomer(cityLine.replace(/^\d+\s*/, "").trim()) || billing.city,
    orderNo,
    openedOn: opened ? iso(opened[1] ?? "", opened[2] ?? "", opened[3] ?? "") : "",
    // רק בלי תאריך בראש המסמך — של השורה הראשונה שיש לה תאריך
    dueDate: due || firstDue,
    supplierNo,
    docTotals: foundTotals(text),
    // רק כשהמסמך עצמו אומר כמה שורות יש בו
    ...(counted.expected !== null ? { linesCheck: counted } : {}),
    docTitle: title || pulledLines[0]?.description || "",
    endCustomer,
    notes,
    lines: pulledLines,
    shipToName: delivery.name,
    shipToContact: shipPerson.name,
    shipToAddress: delivery.address,
    shipToCity: delivery.city,
    shipToPhone: shipPerson.phone || delivery.phone,
    supplierContact: ourRole.contact,
    supplierEmail: ourRole.email,
    registryNote: "",
    // מספרכם / משויך להזמנה / הזמנה פנימית / CUSTOMER PO# — רק מה שנמצא (rules/po-refs.ts)
    ...foundRefs(text, orderNo),
  };
}

function pullDelivery(text: string, buyer: string): { name: string; address: string; city: string; phone: string } {
  const empty = { name: "", address: "", city: "", phone: "" };
  const hebrew = text.match(/כתובת למשלוח:\s*([\s\S]{0,320})/);
  if (hebrew) {
    const raw = (hebrew[1] ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
    const stop = raw.findIndex((line) => /לכבוד|הזמנת רכש/.test(line));
    const block = (stop > 0 ? raw.slice(0, stop) : raw.slice(0, 6)).filter((line) => !isOurs(line) && !isOwnPlace(line));
    const phoneLine = block.find((line) => /טלפון|\+972|^0\d/.test(line)) ?? "";
    const place = block.filter((line) => line !== phoneLine && !/טלפון|פקס/.test(line));
    const city = [...place].reverse().find((line) => line !== place[0] && HEB.test(line) && !/\d{5,}/.test(line)) ?? "";
    const rest = place.filter((line) => line !== city && !/\d{5,}/.test(line));
    const phone = phoneLine.match(/\+?\d[\d\s-]{8,}/)?.[0]?.replace(/\s+/g, "") ?? "";
    return { name: rest[0] ?? "", address: rest.slice(1).join(", "), city, phone };
  }
  if (!/Shipment address/i.test(text)) return empty;
  const after = (text.split(/Shipment address/i)[1] ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  const ship: string[] = [];
  let sawBuyer = false;
  for (const line of after) {
    const bare = line.replace(/Billing address:?/i, "").replace(/Best Regards,?\s*/i, "").replace(/^:+/, "").trim();
    if (!bare || !/[A-Za-z\u0590-\u05FF]/.test(bare)) continue;
    if (buyer && bare.includes(buyer)) {
      if (sawBuyer) break;
      sawBuyer = true;
      continue;
    }
    if (/^(Ohad|CEO|Please|Payment|Total)/i.test(bare)) break;
    ship.push(bare);
    if (ship.length >= 4) break;
  }
  return { name: ship[0] ?? "", address: ship[1] ?? "", city: ship[2] ?? "", phone: "" };
}

function pullBilling(text: string, buyer: string): { address: string; city: string } {
  if (!buyer || !/Billing address/i.test(text)) return { address: "", city: "" };
  const after = (text.split(/Billing address/i)[1] ?? "").split("\n").map((line) => line.trim()).filter(Boolean);
  const lines: string[] = [];
  let copies = 0;
  for (const line of after) {
    const bare = line.replace(/Shipment address:?/i, "").replace(/Best Regards,?\s*/i, "").replace(/^:+/, "").trim();
    if (!bare || !/[A-Za-z]/.test(bare)) continue;
    if (bare.includes(buyer)) {
      copies += 1;
      continue;
    }
    if (copies < 2) continue;
    if (/^(Ohad|CEO|Please|Payment|Total)/i.test(bare)) break;
    lines.push(bare);
    if (lines.length >= 4) break;
  }
  const city = [...lines].reverse().find((line) => /\d{5,}|,\s*Israel/i.test(line)) ?? "";
  return { address: lines.filter((line) => line !== city).join(", "), city };
}

function englishItemText(block: string): string {
  const parts: string[] = [];
  for (const line of block.split("\n").map((row) => row.trim()).filter(Boolean)) {
    if (/^NIS\b/i.test(line) || /^BOX(\s+MODEL\s*\d+)?$/i.test(line) || /^MODEL\s+\d+$/i.test(line)) continue;
    if (/Payment|Remarks|Total|Tax|Please|SHIPPING/i.test(line) || HEB.test(line) || /^BOX MODEL/i.test(line)) break;
    if (/[A-Za-z]{2,}/.test(line)) parts.push(line);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

function pullOurRole(text: string): { contact: string; email: string } {
  let email = "";
  for (const match of text.matchAll(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi)) {
    const tidy = match[0].match(/[A-Z0-9._%+-]+@(?:[A-Z0-9-]+\.)+(?:co\.il|com|net|org|info|biz)/i)?.[0] ?? "";
    if (tidy && isOurs(tidy)) {
      email = tidy;
      break;
    }
  }
  const contact =
    first(text, /([\u0590-\u05FF]{2,14})\s*Contact:/) ||
    first(text, /Contact:\s*([\u0590-\u05FF]{2,14})/) ||
    "";
  if (contact && inOurs(text, text.indexOf(contact))) return { contact, email };
  const own = ownSlice(text);
  const attendant = own.match(/לידי:\s*([\u0590-\u05FF]{2,14})/)?.[1] ?? "";
  return { contact: attendant, email };
}

function phraseNear(before: string, fallback: string): string {
  const tail = before.split(/יח/).at(-1) ?? before;
  const inTail = tail.match(/[\u0590-\u05FF][\u0590-\u05FF"'״׳ ]{2,40}/)?.[0] ?? "";
  if (inTail && !/הערה|מלאי|משלוח|לרשום/.test(inTail)) return inTail;
  const all = [...before.matchAll(/[\u0590-\u05FF][\u0590-\u05FF"'״׳ ]{2,40}/g)].map((item) => item[0]);
  return all.find((item) => !/הערה|מלאי|משלוח|לרשום/.test(item)) ?? all.at(-1) ?? fallback;
}

function pullSleeveAndBase(text: string): PulledLine[] {
  if (!/שרוול/.test(text) || !/בסיס|במה/.test(text)) return [];
  const row = text.match(/(\d[\d,]*\.\d{2})\s+(\d{1,3}(?:,\d{3})*)\s+(מארז[^\n]*)/);
  if (!row) return [];
  const extra = text.slice((row.index ?? 0) + row[0].length).match(/\n\s*(כולל[^\n]+)/)?.[1] ?? "";
  const description = `${row[3] ?? ""} ${extra}`.replace(/[()]/g, (char) => (char === ")" ? "(" : ")")).replace(/\s+/g, " ").trim();
  const qty = digits(row[2] ?? "");
  const total = Number((row[1] ?? "").replace(/,/g, ""));
  const count = Number(qty) || 1;
  const half = unitPriceOf(total, count * 2);
  const when = slashDate(text.match(/(\d{1,2}\/\d{1,2}\/\d{4})\s*תאריך/)?.[1] ?? "");
  const specs = [...text.matchAll(/^([^:\n]{2,40}):\s*(.+?)\s+\d{1,2}\s*$/gm)]
    .map((match) => ({ label: (match[1] ?? "").replace(/\s+/g, " ").trim(), value: (match[2] ?? "").replace(/\s+/g, " ").trim() }))
    .filter((item) => /הדבק|הדפס|למינ|שטנ|נייר|פורמט|מבלט|משקל|סוג/.test(item.label));
  const lineOf = (item: { label: string; value: string }) => `${item.label}: ${item.value}`;
  const glue = specs.find((item) => item.label.startsWith("הדבקה"));
  const glueParts = (glue?.value ?? "").split(/\s*\+\s*/);
  const sleeveGlue = (glueParts.find((part) => /שרוול/.test(part)) ?? "הדבקת שרוול").replace(/הדבקת שרוול.*/, "הדבקת שרוול ישרה");
  const windowGlue = glueParts.find((part) => /חלון/.test(part)) ?? "הדבקת חלון";
  const shared = specs.filter((item) => !item.label.startsWith("הדבקה") && !item.label.startsWith("פורמט פתוח")).map(lineOf);
  const openFormat = specs.filter((item) => item.label.startsWith("פורמט פתוח")).map(lineOf);
  const make = (itemCode: string, own: string[]): PulledLine => ({
    itemCode,
    barcode: "",
    description,
    qty,
    unitPrice: half,
    due: when,
    details: own.join("\n"),
  });
  return [make("שרוול", [sleeveGlue, ...shared]), make("בסיס", [windowGlue, ...shared, ...openFormat])];
}

/**
 * מילים של תא בעברית מתוך שכבת טקסט שמסודרת משמאל לימין ("מט כסף פוייל - Geneo Balance אריזות")
 * → בסדר שבו הן מודפסות ונקראות ("אריזות Geneo Balance - פוייל כסף מט"): המילים בסדר הפוך, ורצף באנגלית/ספרות נשאר כמו שהוא.
 * בלי עברית בתא — כמו שהוא.
 */
export function printedOrder(cell: string): string {
  const words = cell.trim().split(/\s+/).filter(Boolean);
  if (!words.some((w) => HEB.test(w))) return words.join(" ");
  const out: string[] = [];
  let run: string[] = [];
  for (const word of [...words].reverse()) {
    if (!HEB.test(word) && /[A-Za-z0-9]/.test(word)) run.push(word);
    else {
      out.push(...run.reverse(), word);
      run = [];
    }
  }
  out.push(...run.reverse());
  return out.join(" ");
}

/**
 * שורות פריט משכבת הטקסט של PDF — קוד ותיאור מלא בלבד, להשלמת התיאור אחרי ה־AI (descriptionsFromText).
 * לא משמש לקריאה המהירה: בהזמנות האלה שאר הפרטים (ח.פ., מספר הזמנה, הערות) נקראים טוב יותר ב־AI.
 */
export function textTableRows(
  text: string,
): { itemCode: string; description: string }[] {
  const rows: { itemCode: string; description: string }[] = [];
  // טבלה "מס׳ | קוד פריט | תאור פריט | כמות | מחיר | סה״כ" (למשל הזמנת טובין של לקוח ב): השורה בשכבת הטקסט משמאל לימין —
  // סה״כ מחיר כמות <התיאור> קוד מס׳. תיאור ארוך נשבר לשורה שנייה לפני הקוד. התיאור הוא כל התא, כמו שהוא מודפס.
  for (const match of text.matchAll(
    /^(\d{1,3}(?:,\d{3})*\.\d{2})[ \t]+(\d+\.\d{1,4})[ \t]+(\d{1,3}(?:,\d{3})*)[ \t]+([^\n]*?[\u0590-\u05FFA-Za-z][^\n]*?)(?:\n([^\n\d]+?))?[ \t]+(\d{5,}[A-Z]{0,4})[ \t]+(\d{1,3})[ \t]*$/gm,
  )) {
    const total = Number((match[1] ?? "").replace(/,/g, ""));
    const price = Number(match[2] ?? "");
    const qty = Number((match[3] ?? "").replace(/,/g, ""));
    // סה״כ = מחיר × כמות — אחרת זו לא שורת פריט
    if (!(qty > 0) || Math.abs(total - price * qty) > Math.max(1, total * 0.01))
      continue;
    const description = [
      printedOrder(match[4] ?? ""),
      printedOrder(match[5] ?? ""),
    ]
      .filter(Boolean)
      .join(" ");
    rows.push({ itemCode: match[6] ?? "", description });
  }
  return rows;
}

/**
 * התיאור כמו שהוא בקובץ: שורה שה־AI קיצר (למשל רק "אריזות") מקבלת את התיאור המלא משכבת הטקסט, לפי אותו מק״ט —
 * רק כשהתיאור מהקובץ כולל את כל המילים שה־AI החזיר, ועוד.
 */
export function descriptionsFromText(
  lines: PulledLine[],
  text: string,
): PulledLine[] {
  const rows = textTableRows(text);
  if (!rows.length) return lines;
  const key = (code: string) => code.replace(/\s+/g, "").toUpperCase();
  return lines.map((line) => {
    const row = rows.find((r) => key(r.itemCode) === key(line.itemCode));
    if (!row) return line;
    const have = line.description.trim().split(/\s+/).filter(Boolean);
    const full = row.description.split(/\s+/);
    if (full.length <= have.length || !have.every((w) => full.includes(w)))
      return line;
    return { ...line, description: row.description.slice(0, 180) };
  });
}

function pullLines(text: string): PulledLine[] {
  const found: PulledLine[] = [];
  const seen = new Set<string>();
  const kit = pullSleeveAndBase(text);
  for (const line of kit) found.push(line);
  const add = (itemCode: string, description: string, qty: string, unitPrice: string, barcode: string, due = "") => {
    const code = itemCode.trim();
    const when = slashDate(due);
    const amount = digits(qty);
    if (!code && !description.trim()) return;
    const key = `${code}|${when}|${amount}|${description.trim().slice(0, 40)}`;
    if (!code || seen.has(key)) return;
    seen.add(key);
    found.push({
      itemCode: code,
      barcode,
      description: description.replace(/\s+/g, " ").replace(/^יח\s+/, "").trim().slice(0, 180),
      qty: amount,
      unitPrice: money(unitPrice),
      due: when,
      details: "",
    });
  };

  for (const match of text.matchAll(
    /(\d[\d,]*\.\d{2})\s+(\d+\.\d+)\s+ש"?ח\s+([\d,.']+)\s+'?([\d,.']+)\s+יח\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(.+?)\s+([A-Z][A-Z0-9-]{3,})\s+(\d+)\s*$/gm,
  )) {
    add(match[7] ?? "", match[6] ?? "", match[4] ?? "", match[2] ?? "", "", match[5] ?? "");
  }
  for (const match of text.matchAll(
    /(\d[\d,]*\.\d{2})\s+(\d+\.\d+)\s+ש"?ח\s+יחידה\s+([\d,]+)\s+(\d{1,2}\/\d{1,2}\/\d{2,4})\s+(.+?)\s+(\S+)\s+(\d+)\s*$/gm,
  )) {
    add(match[6] ?? "", match[5] ?? "", match[3] ?? "", match[2] ?? "", "", match[4] ?? "");
  }
  for (const match of text.matchAll(/^(\d[\d,]*\.\d{2})\s+(\d{1,3}(?:,\d{3})*)\s+([\u0590-\u05FF][^\n]*)$/gm)) {
    const qty = Number((match[2] ?? "").replace(/,/g, ""));
    const total = Number((match[1] ?? "").replace(/,/g, ""));
    const unit = unitPriceOf(total, qty);
    const extra = text.slice((match.index ?? 0) + (match[0]?.length ?? 0)).match(/^\s*\n([^\d\n][^\n]*)/);
    const description = [match[3] ?? "", extra?.[1] ?? ""].filter((part) => part && !/^\d+$/.test(part.trim())).join(" ");
    if (/שרוול/.test(description) && /בסיס|במה/.test(description)) continue;
    const when = text.match(/(\d{1,2}\/\d{1,2}\/\d{4})\s*תאריך/)?.[1] ?? "";
    add("—", description, match[2] ?? "", unit, "", when);
  }
  for (const match of text.matchAll(/NIS\s*[\d,]+\.\d{2}\s*NIS\s*(\d+\.\d{3,4})(\d{1,2}\/\d{2}\/\d{2})([\d,]+)/g)) {
    const block = text.slice(match.index ?? 0, (match.index ?? 0) + 500);
    const description = englishItemText(block);
    const model = description.match(/Model\s+(\d+)/i)?.[1] ?? "";
    const code = model ? `BOX MODEL ${model}` : block.match(/\bBOX MODEL\s*\d+\b/i)?.[0]?.replace(/\s+/g, " ") ?? "BOX MODEL 5";
    add(code, description, match[3] ?? "", match[1] ?? "", "", match[2] ?? "");
  }
  for (const match of text.matchAll(/(\d{1,3}(?:,\d{3})*\.\d{2})\s+(\d{1,3}(?:,\d{3})*)\s+(.+?)\s+(CARD[A-Za-z0-9]+)/g)) {
    add(match[4] ?? "", match[3] ?? "", match[2] ?? "", "", "");
  }
  for (const match of text.matchAll(/(\d{1,3}(?:,\d{3})*)\s+(מפרט זהה[^A-Z]*?)\s+(CARD[A-Za-z0-9]+)/g)) {
    add(match[3] ?? "", match[2] ?? "", match[1] ?? "", "", "");
  }
  // Priority: ברקוד, "מק״ט ספק" בגופן ברקוד (*CODE*), מק״ט, מספר שורה. כשהתא של מק״ט הספק ריק נשאר "**", והמק״ט הוא מה שאחריו
  // (לקוח ה PO26000104, 19.11.2026: "7290000529424 ** BXADOGRVE 4" — שלוש שורות כאלה נשמטו)
  for (const match of text.matchAll(/(729\d{10})\s+(?:\*\s*\*\s+([A-Z][A-Z0-9]{3,})|\*?([A-Z][A-Z0-9]{3,})\*?)/g)) {
    const code = (match[2] ?? match[3] ?? "").replace(/\*/g, "");
    const before = text.slice(Math.max(0, (match.index ?? 0) - 180), match.index ?? 0);
    const qty = before.match(/(\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s*יח/g)?.at(-1) ?? "";
    const price = before.match(/(\d+\.\d{3})\s*ש"ח/)?.[1] ?? "";
    add(code, phraseNear(before, code), qty.replace(/[^\d.,]/g, ""), price, match[1] ?? "");
  }
  for (const match of text.matchAll(/\*(\d{4,})\*\s+(\d{4,})/g)) {
    const code = match[2] ?? "";
    const before = text.slice(Math.max(0, (match.index ?? 0) - 220), match.index ?? 0);
    const qty = before.match(/(\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s*יח/g)?.at(-1) ?? "";
    const price = before.match(/(\d+\.\d+)\s*ש"ח/)?.[1] ?? "";
    const due = [...before.matchAll(/(\d{1,2}\/\d{1,2}\/\d{2,4})/g)].at(-1)?.[1] ?? "";
    add(code, phraseNear(before, code), qty.replace(/[^\d.,]/g, ""), price, before.match(/\d{12,14}/)?.[0] ?? "", due);
  }
  for (const match of text.matchAll(/\*([A-Z][A-Z0-9]{3,})\*\s+([A-Z][A-Z0-9]{3,})/g)) {
    const code = match[2] ?? match[1] ?? "";
    const before = text.slice(Math.max(0, (match.index ?? 0) - 180), match.index ?? 0);
    const qty = before.match(/(\d{1,3}(?:,\d{3})*(?:\.\d+)?)\s*יח/g)?.at(-1) ?? "";
    const price = before.match(/(\d+\.\d{3})\s*ש"ח/)?.[1] ?? "";
    const due = [...before.matchAll(/(\d{1,2}\/\d{1,2}\/\d{2,4})/g)].at(-1)?.[1] ?? "";
    const barcode = [...before.matchAll(/729\d{10}/g)].at(-1)?.[0] ?? "";
    // אותה שורה כבר נקראה לפי הברקוד שלה (הדפוס שלמעלה): לא נכנסת שוב רק כי נמצא לידה תאריך
    if (barcode && found.some((l) => l.itemCode === code && l.barcode === barcode)) continue;
    add(code, phraseNear(before, code), qty.replace(/[^\d.,]/g, ""), price, barcode, due);
  }
  const marker = text.match(/(\d+)\s*ידני\s*של\s*\d+\s*קרטון\s*(\d+\.\d+)/);
  if (marker && marker.index != null) {
    const before = text.slice(Math.max(0, marker.index - 280), marker.index);
    const raw = [...before.matchAll(/(?:^|\n)(\d{5,6})(?=\s*\n)/g)].at(-1)?.[1] ?? "";
    const itemCode = raw.length === 6 ? raw.slice(1) : raw;
    const description = before
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => (/[\u0590-\u05FF]/.test(line) || /^\d\s*\/\s*\d{3,4}$/.test(line)) && !/טל|פקס|דגניה|הזמנת|קוד פריט|יחידת|שעה|נתניה|ת\.ד|למכתבים|שיק|מכתב|^תאריך|דפוס בע|בע"מ|בע״מ/.test(line) && !isOurs(line))
      .slice(-3)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    if (itemCode) add(itemCode, description, marker[1] ?? "", marker[2] ?? "", "");
  }
  return found.filter((line) => line.qty || line.description);
}

function slashDate(value: string): string {
  const match = value.match(/(\d{1,2})[./](\d{1,2})[./](\d{2,4})/);
  if (!match) return "";
  return iso(match[1] ?? "", match[2] ?? "", match[3] ?? "");
}

/** הזמנת custr שהגיעה כטקסט בלבד (בלי מיקומים): לא מנחשים עמודות — מסמנים כהזמנה מחו״ל ומבקשים את ה־PDF */
function custrWithoutLayout(text: string): PulledOrder | null {
  if (!/custr ITEM/i.test(text) && !(/@custr.com/i.test(text) && /PURCHASE ORDER/i.test(text))) return null;
  return {
    ...emptyOrder(),
    customer: "custr International LLC",
    foreign: true,
    layoutNotes: ["הזמנת custr נקראה בלי מיקום הטקסט. פתחו אותה מקובץ ה־PDF כדי לשייך את העמודות"],
  };
}

function emptyOrder(): PulledOrder {
  return {
    customer: "", taxId: "", contact: "", phone: "", email: "", address: "", city: "", orderNo: "", openedOn: "", dueDate: "",
    supplierNo: "", docTitle: "", endCustomer: "", notes: "", lines: [], shipToName: "", shipToContact: "", shipToAddress: "",
    shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "",
  };
}

/**
 * מסמך שלנו ולא הזמנה: תעודת משלוח של אות הזהב (מספר M00001/26, כותרת plant.example) — לא נקלטת כהזמנה.
 * הזמנה של לקוח מזכירה אותנו ב"לכבוד" / במייל, לכן צריך את שלושתם: תעודת משלוח + מספר תעודה שלנו + הכתובת שלנו.
 * מחזיר את מספר התעודה, או "" כשזו לא תעודה שלנו.
 */
/**
 * מסמך שאינו הזמנה של לקוח אלינו — הסיבה, או "" (נראה כמו הזמנה של לקוח). לפי כיוון המסמך, לא לפי החברה:
 * אותה חברה יכולה להיות לקוח (שולחת לנו הזמנה) וגם ספק (אנחנו מזמינים ממנה — לקוח א).
 * • תעודת משלוח שלנו.
 * • הזמנת רכש של אות הזהב לספק (חשבשבת): "ח.פ. ספק:" של חברה אחרת, "מספר הזמנת הרכש של 'אות הזהב'", "למזמין".
 * • אישור הזמנה של ספק אלינו: "אישור הזמנה" / Order Confirmation, ו"לכבוד: אות הזהב".
 */
/** סוג מסמך מה־AI (docType) — הסיבה בעברית, או "" כשזו הזמנה של לקוח */
export const DOC_TYPE_WARNING = "ייתכן שזו לא הזמנה של לקוח";
/** ההערה שמלווה קריאה שנשמרה למרות שהקורא אמר "לא הזמנה של לקוח" */
export function docTypeWarningNote(reason: string): string {
  return `${DOC_TYPE_WARNING}: הקורא אמר "${reason}". השורות שנקראו נשמרו — לבדוק לפני הפתיחה`;
}

export function docTypeReason(docType: string | undefined): string {
  if (docType === "our_purchase_order") return "זו הזמנת רכש של אות הזהב לספק, לא הזמנה של לקוח";
  if (docType === "supplier_document") return "זה מסמך של ספק לאות הזהב (אישור הזמנה / חשבונית / תעודת משלוח), לא הזמנה של לקוח";
  if (docType === "not_order") return "זה לא מסמך הזמנה";
  return "";
}

export function notCustomerOrder(text: string): string {
  const t = String(text ?? "").replace(/\s+/g, " ");
  const note = ourDeliveryNote(t);
  if (note) return `זו תעודת משלוח של אות הזהב (${note}), לא הזמנת רכש`;
  const supplierTax = /ח\.?\s*פ\.?\s*ספק\s*:?\s*(\d{9})/.exec(t)?.[1] ?? "";
  const ourPo =
    /הזמנת\s+הרכש\s+של\s*["״׳']*\s*אות\s+הזהב/.test(t) ||
    (/אות\s+הזהב/.test(t) && !!supplierTax && !OWN_TAX.has(supplierTax) && /הז['׳]?\s*ספק|יש להודיע[^.]{0,40}למזמין/.test(t));
  if (ourPo) {
    const no = /הזמנת\s+רכש\s+(?:מס['׳]?\s*)?(\d{3,})/.exec(t)?.[1];
    return `זו הזמנת רכש של אות הזהב לספק${no ? ` (${no})` : ""}, לא הזמנה של לקוח`;
  }
  if (/אישור\s+הזמנה|order\s+confirmation/i.test(t) && /לכבוד\s*:?\s*אות\s+הזהב/.test(t)) {
    const no = /(?:אישור\s+הזמנה\s+מספר|מספר\s+אישור\s+הזמנה)\s*:?\s*([A-Z]?\d{4,})/i.exec(t)?.[1] ?? /\b([A-Z]\d{6,})\s+אישור\s+הזמנה/.exec(t)?.[1];
    return `זה אישור הזמנה של ספק לאות הזהב${no ? ` (${no})` : ""}, לא הזמנה של לקוח`;
  }
  return "";
}

export function ourDeliveryNote(text: string): string {
  const t = String(text ?? "");
  if (!/plant\.example/i.test(t)) return "";
  // תעודה באנגלית: Packing List, מספר P00001/26
  if (/Packing\s*List/i.test(t)) return /\bP\d{5}\/\d{2}\b/.exec(t)?.[0] ?? "";
  if (!/תעודת\s*משלוח|משלוח\s*תעודת/.test(t)) return "";
  return /\bM\d{5}\/\d{2}\b/.exec(t)?.[0] ?? "";
}
