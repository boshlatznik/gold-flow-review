/**
 * ייבוא נתוני התקנה (/setup/import, the owner 8.12): לקוחות, פריטים (מק״טים) ומבלטים מקובץ CSV / Excel או מהדבקה.
 * כאן החלק הטהור, שרץ גם בדפדפן וגם בשרת: השדות של כל לשונית, זיהוי עמודות לפי הכותרת, ניקוי ערכים, בדיקת שורה
 * לפני השליחה (חסר שדה חובה, מספר שגוי, כפילות בקובץ), קובצי תבנית וקובץ שגיאות.
 * הכתיבה עצמה — api/data-import.ts, דרך אותן פונקציות שהמסכים משתמשים בהן (לקוח חדש, פריט חדש, מבלט חדש).
 *
 * לא עושה: לא כותב למסד ולא קורא קובץ (import-parse.ts).
 */
import type { MessageKey } from "@/lib/i18n/he";
import { dotKey } from "./dies";
import { descriptionKey, itemKey } from "./items";

export type ImportKind = "customers" | "items" | "dies" | "wip";
export const IMPORT_KINDS: ImportKind[] = ["customers", "items", "dies", "wip"];
export const isImportKind = (v: unknown): v is ImportKind => typeof v === "string" && (IMPORT_KINDS as string[]).includes(v);

/** עד כמה שורות בקובץ, כמה שורות בבדיקה המקדימה, וכמה שורות בכל חבילה לשרת */
export const MAX_ROWS = 20_000;
export const PREVIEW_ROWS = 50;
export const BATCH = 500;
/** גודל קובץ מקסימלי בדפדפן */
export const MAX_FILE_BYTES = 15_000_000;

/** מאיפה השורות באות: קובץ (נקרא בדפדפן), או חשבשבת של הלקוח (נמשך בשרת דרך GOLD FLOW Server). משם והלאה — אותה התאמה, בדיקה וקליטה */
export type ImportSource = "file" | "hashavshevet";
export const IMPORT_SOURCES: ImportSource[] = ["file", "hashavshevet"];
export const isImportSource = (v: unknown): v is ImportSource => typeof v === "string" && (IMPORT_SOURCES as string[]).includes(v);

/**
 * ההתאמה הקבועה של מקור חשבשבת (שמות העמודות מבונה המשיכה, 9.12): שדה ← העמודה בשורות שנמשכו.
 * agent / agentName / currency / price נמשכים אבל אין להם שדה כאן. alterNum = מפתח חליפי, שהמפעל משתמש בו ל־DOT.
 */
export const HASHAVSHEVET_MAPPING: Record<ImportKind, Record<string, string>> = {
  customers: { customerNo: "key", name: "name", taxId: "taxId", address: "address", city: "city", phone: "phone", email: "email", paymentTerms: "terms" },
  items: { code: "key", description: "name", dot: "alterNum" },
  dies: {},
  wip: {},
};

/** number = כמות שלמה (פסיקים / נקודות של אלפים), delivery = איסוף עצמי / משלוח, int = ספרות בלבד, list = כמה ערכים בתא (מופרדים ב־| או ;) */
export type FieldType = "text" | "taxId" | "yesno" | "date" | "dot" | "number" | "delivery" | "int" | "list";
export type FieldSpec = {
  key: string;
  label: MessageKey;
  required?: boolean;
  type?: FieldType;
  /** כותרות שמזהים אוטומטית (בעברית ובאנגלית); ההשוואה בלי רווחים, גרשיים ומקפים */
  aliases: string[];
};

export const FIELDS: Record<ImportKind, FieldSpec[]> = {
  customers: [
    { key: "name", label: "imp.f.cName", required: true, aliases: ["שם לקוח", "שם", "לקוח", "שם החברה", "customer", "customer name", "name", "company", "company name"] },
    { key: "taxId", label: "imp.f.cTaxId", type: "taxId", aliases: ["ח.פ.", "חפ", "ח.פ / ע.מ", "עוסק מורשה", "מספר עוסק", "ע.מ", "tax id", "taxid", "vat", "vat number", "company number", "registration number"] },
    { key: "customerNo", label: "imp.f.cNo", aliases: ["מספר לקוח", "מס לקוח", "מס׳ לקוח", "קוד לקוח", "customer no", "customer number", "customer id", "customer code", "account"] },
    { key: "address", label: "imp.f.cAddress", aliases: ["כתובת", "רחוב", "address", "street"] },
    { key: "city", label: "imp.f.cCity", aliases: ["עיר", "יישוב", "city", "town"] },
    { key: "phone", label: "imp.f.cPhone", aliases: ["טלפון", "נייד", "פלאפון", "phone", "tel", "telephone", "mobile"] },
    { key: "email", label: "imp.f.cEmail", aliases: ["מייל", "אימייל", "דוא״ל", "דואר אלקטרוני", "email", "e-mail", "mail"] },
    { key: "contact", label: "imp.f.cContact", aliases: ["איש קשר", "שם איש קשר", "contact", "contact name", "contact person"] },
    { key: "paymentTerms", label: "imp.f.cTerms", aliases: ["תנאי תשלום", "תשלום", "payment terms", "terms", "payment"] },
    { key: "foreign", label: "imp.f.cForeign", type: "yesno", aliases: ["חו״ל", "לקוח חו״ל", "חוץ לארץ", "foreign", "export", "overseas"] },
    { key: "currency", label: "imp.f.cCurrency", aliases: ["מטבע", "currency"] },
    { key: "incoterms", label: "imp.f.cIncoterms", aliases: ["אינקוטרמס", "incoterms", "incoterm"] },
    { key: "hsCode", label: "imp.f.cHs", aliases: ["hs code", "hs", "קוד מכס", "hscode"] },
    { key: "docLang", label: "imp.f.cLang", aliases: ["שפת מסמכים", "שפה", "language", "doc lang", "doc language"] },
    { key: "shipAddress", label: "imp.f.cShip", aliases: ["כתובת אספקה", "מקום אספקה", "delivery address", "ship to", "shipping address"] },
    { key: "sites", label: "imp.f.cSites", type: "list", aliases: ["כתובות נוספות", "מקומות אספקה", "אתרי אספקה", "נקודות אספקה", "other addresses", "delivery sites", "ship to addresses", "sites"] },
    { key: "docsEmails", label: "imp.f.cDocsMails", aliases: ["מיילים לתעודות", "מייל לתעודות משלוח", "מיילים לתעודות משלוח", "מייל מסמכים", "docs emails", "document emails", "delivery note emails", "invoice email"] },
    { key: "deliveryMethod", label: "imp.f.cMethod", type: "delivery", aliases: ["אופן אספקה", "אספקה", "משלוח / איסוף", "ברירת מחדל אספקה", "delivery method", "delivery", "shipping method", "pickup"] },
    { key: "agentNo", label: "imp.f.cAgentNo", type: "int", aliases: ["מספר סוכן", "מס סוכן", "סוכן", "קוד סוכן", "agent", "agent no", "agent number", "agent code", "sales agent"] },
  ],
  items: [
    { key: "code", label: "imp.f.iCode", aliases: ["מקט", "מק״ט", "מספר פריט", "קוד פריט", "item code", "item no", "item number", "sku", "code", "part number", "part no"] },
    { key: "description", label: "imp.f.iDesc", required: true, aliases: ["תיאור", "תיאור פריט", "שם פריט", "פריט", "description", "item", "item name", "item description", "name", "product"] },
    { key: "customer", label: "imp.f.iCustomer", aliases: ["לקוח", "שם לקוח", "customer", "customer name", "client"] },
    { key: "customerCode", label: "imp.f.iCustCode", aliases: ["מקט לקוח", "מק״ט לקוח", "מספר פריט לקוח", "customer sku", "customer code", "customer part", "customer part number", "customer item"] },
    { key: "barcode", label: "imp.f.iBarcode", aliases: ["ברקוד", "ברקוד פריט", "barcode", "ean", "gtin", "upc"] },
    { key: "dot", label: "imp.f.iDot", type: "dot", aliases: ["dot", "דוט", "מבלט", "מספר מבלט", "die", "die number"] },
    { key: "details", label: "imp.f.iDetails", aliases: ["פרטים", "lot", "details", "variant"] },
    { key: "notes", label: "imp.f.iNotes", aliases: ["הערות", "הערה", "notes", "remarks", "note", "comments"] },
    { key: "unit", label: "imp.f.iUnit", aliases: ["יחידה", "יחידת מידה", "יח׳", "יח", "unit", "uom", "unit of measure"] },
  ],
  dies: [
    { key: "dot", label: "imp.f.dDot", required: true, type: "dot", aliases: ["dot", "דוט", "מבלט", "מספר מבלט", "מספר dot", "die", "die number", "die no"] },
    { key: "location", label: "imp.f.dLocation", required: true, aliases: ["מיקום", "מיקום במחסן", "מדף", "location", "shelf", "place", "bin"] },
    { key: "strip", label: "imp.f.dStrip", type: "yesno", aliases: ["פירוק", "יחידת פירוק", "strip", "stripping"] },
    { key: "stripLocation", label: "imp.f.dStripLoc", aliases: ["מיקום פירוק", "מיקום מערכת פירוק", "strip location", "stripping location"] },
    { key: "arrivedOn", label: "imp.f.dArrived", type: "date", aliases: ["תאריך הגעה", "הגיע", "תאריך קליטה", "arrived", "arrival date", "arrived on", "received"] },
    { key: "knife", label: "imp.f.dKnife", aliases: ["מידה סכין", "מידת סכין", "סכין", "knife", "knife size"] },
    { key: "note", label: "imp.f.dNote", aliases: ["הערה", "הערות", "note", "notes", "remarks"] },
  ],
  // עבודות פתוחות מהמערכת הקודמת: כל שורה נהיית פקע אמיתית ברצפה. המפתח — מספר הפקע הישן (legacy_no), כך שהרצה חוזרת לא מכפילה
  wip: [
    { key: "legacyNo", label: "imp.f.wLegacy", required: true, aliases: ["מספר פקע", "מס פקע", "פקע", "מספר עבודה", "מס עבודה", "עבודה", "מספר ג׳וב", "job", "job no", "job number", "wo", "wo no", "work order", "order number", "po"] },
    { key: "customer", label: "imp.f.wCustomer", required: true, aliases: ["לקוח", "שם לקוח", "customer", "customer name", "client"] },
    { key: "item", label: "imp.f.wItem", required: true, aliases: ["מקט", "מק״ט", "פריט", "תיאור", "תיאור פריט", "שם פריט", "item", "item code", "sku", "description", "product"] },
    { key: "qty", label: "imp.f.wQty", required: true, type: "number", aliases: ["כמות", "כמות להזמנה", "כמות לייצור", "qty", "quantity", "qty ordered", "amount"] },
    { key: "dueDate", label: "imp.f.wDue", required: true, type: "date", aliases: ["תאריך אספקה", "תאריך יעד", "יעד", "תאריך", "מועד אספקה", "due", "due date", "delivery date", "date", "deadline"] },
    { key: "station", label: "imp.f.wStation", required: true, aliases: ["תחנה", "תחנה נוכחית", "שלב", "שלב נוכחי", "station", "current station", "stage", "current stage", "step"] },
    { key: "orderNo", label: "imp.f.wOrderNo", aliases: ["מספר הזמנה", "מס הזמנה", "הזמנה", "הזמנת לקוח", "order", "order no", "customer po", "po number"] },
    { key: "details", label: "imp.f.wDetails", aliases: ["פרטים", "הערות", "הערה", "details", "notes", "remarks"] },
  ],
};

/** המפתח של שם עמודה להשוואה: בלי רווחים, סימנים ואותיות גדולות — "ח.פ." = "חפ", "Item Code" = "item code" */
export function headerKey(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9א-ת]/g, "");
}

/** מיפוי: לכל שדה — אינדקס העמודה בקובץ, או -1 */
export type Mapping = Record<string, number>;

/**
 * זיהוי עמודות אוטומטי: קודם מה שנשמר מהפעם הקודמת במפעל (לפי שם העמודה), אחר כך כותרת זהה לאחד הכינויים.
 * עמודה אחת משרתת שדה אחד בלבד.
 */
export function autoMap(kind: ImportKind, headers: string[], remembered: Record<string, string> = {}): Mapping {
  const keys = headers.map(headerKey);
  const taken = new Set<number>();
  const out: Mapping = {};
  for (const f of FIELDS[kind]) {
    out[f.key] = -1;
    const mem = remembered[f.key];
    const memAt = mem ? keys.findIndex((k, i) => !taken.has(i) && k !== "" && k === headerKey(mem)) : -1;
    if (memAt >= 0) {
      out[f.key] = memAt;
      taken.add(memAt);
    }
  }
  for (const f of FIELDS[kind]) {
    if (out[f.key]! >= 0) continue;
    const want = new Set(f.aliases.map(headerKey));
    const at = keys.findIndex((k, i) => !taken.has(i) && k !== "" && want.has(k));
    if (at >= 0) {
      out[f.key] = at;
      taken.add(at);
    }
  }
  return out;
}

/** שדות החובה שאין להם עמודה */
export function unmappedRequired(kind: ImportKind, mapping: Mapping): FieldSpec[] {
  return FIELDS[kind].filter((f) => f.required && (mapping[f.key] ?? -1) < 0);
}

/** מה לשמור במפעל לפעם הבאה: שדה ← שם העמודה בקובץ */
export function rememberable(kind: ImportKind, headers: string[], mapping: Mapping): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of FIELDS[kind]) {
    const at = mapping[f.key] ?? -1;
    if (at >= 0 && headers[at]?.trim()) out[f.key] = headers[at]!.trim();
  }
  return out;
}

export type ImportRecord = Record<string, string>;

const YES = new Set(["כן", "yes", "y", "true", "1", "x", "v", "✓"]);
const NO = new Set(["לא", "no", "n", "false", "0"]);

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/** תאריך: 2026-12-08, 2026/12/08, 08/12/2026 14:30, 8.12.26, 8 Dec 2026 או מספר סידורי של Excel ← 2026-12-08. לא תאריך — "" */
export function cleanDate(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  let y = 0;
  let m = 0;
  let d = 0;
  let hit = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s);
  if (hit) [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  else if ((hit = /^(\d{1,2})[./-](\d{1,2})[./-](\d{2}|\d{4})(?:[T ,].*)?$/.exec(s))) {
    [d, m, y] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
    if (hit[3]!.length === 2) y += 2000;
  } else if ((hit = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*\.?[ ,-]*(\d{2}|\d{4})$/.exec(s)) && MONTHS[hit[2]!.toLowerCase()]) {
    [d, m, y] = [Number(hit[1]), MONTHS[hit[2]!.toLowerCase()]!, Number(hit[3])];
    if (hit[3]!.length === 2) y += 2000;
  } else if (/^\d{5}(\.\d+)?$/.test(s)) {
    // מספר סידורי של Excel (1900): 25569 = 1970-01-01. החלק אחרי הנקודה הוא השעה — לא נוגע ביום
    const t = new Date(Math.floor(Number(s) - 25569) * 86_400_000);
    [y, m, d] = [t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate()];
  } else return "";
  const t = new Date(Date.UTC(y, m - 1, d));
  if (y < 1990 || y > 2100 || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return "";
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * כמות שלמה מטקסט: "1,200", "1.200", "1 200", "1,200.00", "1.200,00", "12000" ← ספרות בלבד. לא כמות שלמה (12.5, טקסט) — "".
 * פסיק או נקודה לפני בדיוק שלוש ספרות הם אלפים; הסימן האחרון כשיש שניהם הוא השבר.
 */
export function cleanNumber(raw: string): string {
  const s = raw.replace(/[\s\u00a0\u202f'’]/g, "").replace(/^[+]/, "");
  if (!s || !/^\d[\d.,]*$/.test(s)) return "";
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let whole = s;
  let frac = "";
  if (lastDot >= 0 && lastComma >= 0) {
    const at = Math.max(lastDot, lastComma);
    whole = s.slice(0, at);
    frac = s.slice(at + 1);
  } else if (lastDot >= 0 || lastComma >= 0) {
    const at = Math.max(lastDot, lastComma);
    const after = s.slice(at + 1);
    const sep = s[at]!;
    const several = s.split(sep).length > 2;
    if (several || after.length === 3) whole = s;
    else {
      whole = s.slice(0, at);
      frac = after;
    }
  }
  if (!/^\d+$/.test(whole.replace(/[.,]/g, "")) || (frac && !/^0*$/.test(frac))) return "";
  const digits = whole.replace(/[.,]/g, "");
  return digits.replace(/^0+(?=\d)/, "");
}

/** "pickup" / "delivery" / "" לפי הערך שבקובץ ("איסוף עצמי", "משלוח", ...). ערך אחר — null */
export function cleanDelivery(raw: string): "pickup" | "delivery" | "" | null {
  const s = raw.trim().toLowerCase().replace(/[^a-zא-ת ]/g, "");
  if (!s) return "";
  if (/^(pickup|pick up|collect|self pickup|איסוף|איסוף עצמי|עצמי|לקוח אוסף)$/.test(s)) return "pickup";
  if (/^(delivery|ship|shipping|משלוח|הובלה|אספקה|שליח)$/.test(s)) return "delivery";
  return null;
}

/** מפתח השוואה של שם לקוח: בלי רווחים, סימנים ואותיות גדולות, ובלי סיומת חברה (בע״מ / Ltd / Inc...) — "אקמה בע״מ" = "אקמה", "ACME Ltd." = "acme" */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9א-ת]/g, "").replace(/(בעמ|ltd|limited|inc|llc|corp|co)$/, "");
}

/** אותו ביטוי כמו nameKey, בתוך SQL (api/data-import.ts) — שני המקומות חייבים להישאר זהים */
export const NAME_KEY_SQL = (col: string) => `regexp_replace(regexp_replace(lower(${col}), '[^a-z0-9א-ת]', '', 'g'), '(בעמ|ltd|limited|inc|llc|corp|co)$', '')`;

/** כתובות אספקה נוספות מתא אחד: מופרדות ב־| או ;, בלי כפולות (בלי רווחים כפולים ובלי הבדל אותיות) */
export function splitSites(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[|;\n]/)) {
    const a = part.replace(/\s+/g, " ").trim();
    const k = a.toLowerCase().replace(/[\s,.-]/g, "");
    if (a && !seen.has(k)) {
      seen.add(k);
      out.push(a);
    }
  }
  return out;
}

/** "כן" / "לא" / "" לפי הערך שבקובץ (yes, true, 1 ...). ערך אחר — null */
export function cleanYesNo(raw: string): "כן" | "לא" | "" | null {
  const s = raw.trim().toLowerCase();
  if (!s) return "";
  if (YES.has(s)) return "כן";
  if (NO.has(s)) return "לא";
  return null;
}

/** ערכים נקיים: רווחים כפולים, ח.פ. בספרות, כן/לא, תאריך. מה שלא ניתן לקרוא נשאר כמו שהוא — השורה תסומן בבדיקה */
export function cleanRecord(kind: ImportKind, rec: ImportRecord): ImportRecord {
  const out: ImportRecord = {};
  for (const f of FIELDS[kind]) {
    const raw = (f.type === "list" ? (rec[f.key] ?? "").replace(/\r?\n/g, " | ") : rec[f.key] ?? "").replace(/\s+/g, " ").trim();
    if (f.type === "number") out[f.key] = cleanNumber(raw) || raw;
    else if (f.type === "int") out[f.key] = /^\d+$/.test(raw.replace(/\.0+$/, "")) ? raw.replace(/\.0+$/, "") : raw;
    else if (f.type === "delivery") out[f.key] = cleanDelivery(raw) ?? raw;
    else if (f.type === "list") out[f.key] = splitSites(raw).join(" | ");
    else if (f.type === "taxId") out[f.key] = /^[\d\s.\-/]*$/.test(raw) ? raw.replace(/\D/g, "") : raw;
    else if (f.type === "yesno") out[f.key] = cleanYesNo(raw) ?? raw;
    else if (f.type === "date") out[f.key] = cleanDate(raw) || raw;
    else out[f.key] = raw;
  }
  return out;
}

/** שורה אחת מהקובץ לפי המיפוי (ערכים גולמיים) */
export function recordOf(kind: ImportKind, cells: string[], mapping: Mapping): ImportRecord {
  const out: ImportRecord = {};
  for (const f of FIELDS[kind]) {
    const at = mapping[f.key] ?? -1;
    out[f.key] = at >= 0 ? String(cells[at] ?? "") : "";
  }
  return out;
}

/** by — לפי מה נקבעה כפילות בקובץ: מספר לקוח, ח.פ. או שם (מנורמל) */
export type RowProblem = { code: "missing" | "number" | "date" | "yesno" | "value" | "dup"; field?: string; of?: number; by?: "no" | "tax" | "name" | "code" | "desc" | "dot" | "job" };

/** מה שגוי בשורה עצמה, לפני כל מבט במסד (שדה חובה חסר, מספר או תאריך שגויים) */
export function rowProblem(kind: ImportKind, rec: ImportRecord): RowProblem | null {
  const f = FIELDS[kind];
  for (const s of f) if (s.required && !(rec[s.key] ?? "").trim()) return { code: "missing", field: s.key };
  for (const s of f) {
    const v = (rec[s.key] ?? "").trim();
    if (!v) continue;
    if (s.type === "taxId" && !/^\d{5,9}$/.test(v) && cleanYesNo(rec.foreign ?? "") !== "כן") return { code: "number", field: s.key };
    if (s.type === "dot" && kind === "dies" && !/\d/.test(dotKey(v))) return { code: "number", field: s.key };
    if (s.type === "date" && !cleanDate(v)) return { code: "date", field: s.key };
    if (s.type === "yesno" && cleanYesNo(v) === null) return { code: "yesno", field: s.key };
    if (s.type === "number" && (!/^\d+$/.test(v) || Number(v) <= 0 || Number(v) > 2_000_000_000)) return { code: "number", field: s.key };
    if (s.type === "int" && !/^\d{1,9}$/.test(v)) return { code: "number", field: s.key };
    if (s.type === "delivery" && v !== "pickup" && v !== "delivery") return { code: "value", field: s.key };
  }
  return null;
}

/** מפתחות הזיהוי של שורה, לפי סדר חשיבות: שתי שורות עם אותו מפתח הן אותו דבר (כפילות בקובץ). לקוח: מספר לקוח, ח.פ., ואז שם מנורמל */
export function identityKeys(kind: ImportKind, rec: ImportRecord): { key: string; by: NonNullable<RowProblem["by"]> }[] {
  if (kind === "customers") {
    const nk = nameKey(rec.name ?? "");
    return [
      rec.customerNo ? { key: `no:${rec.customerNo.toLowerCase()}`, by: "no" as const } : null,
      rec.taxId && /^\d+$/.test(rec.taxId) ? { key: `tax:${rec.taxId}`, by: "tax" as const } : null,
      nk ? { key: `name:${nk}`, by: "name" as const } : null,
    ].filter((x): x is { key: string; by: "no" | "tax" | "name" } => x !== null);
  }
  if (kind === "items") {
    const code = itemKey(rec.code ?? "");
    if (code) return [{ key: `code:${code}`, by: "code" }];
    const d = descriptionKey(rec.description ?? "");
    return d ? [{ key: `desc:${(rec.customer ?? "").toLowerCase()}|${d}`, by: "desc" }] : [];
  }
  if (kind === "wip") {
    const job = (rec.legacyNo ?? "").toLowerCase().replace(/\s+/g, "");
    return job ? [{ key: `job:${job}`, by: "job" }] : [];
  }
  const k = dotKey(rec.dot ?? "");
  return k ? [{ key: `dot:${k}`, by: "dot" }] : [];
}

/**
 * בדיקת כל הקובץ לפני השליחה: לכל שורה — הבעיה שלה, או null. שורה שחוזרת על שורה קודמת בקובץ מסומנת ככפילות
 * (הראשונה נקלטת, השאר מדולגות; `by` אומר לפי מה — מספר לקוח, ח.פ. או שם, והמסך מציע לאחד את הכרטיסים).
 * @param rows שורות נקיות (cleanRecord)
 * @param firstRow מספר השורה בקובץ של הראשונה (כותרת = 1, אז 2)
 */
export function fileChecks(kind: ImportKind, rows: ImportRecord[], firstRow = 2): (RowProblem | null)[] {
  const seen = new Map<string, number>();
  return rows.map((rec, i) => {
    const own = rowProblem(kind, rec);
    if (own) return own;
    const keys = identityKeys(kind, rec);
    for (const k of keys) {
      const at = seen.get(k.key);
      if (at !== undefined) return { code: "dup", of: at, by: k.by } as RowProblem;
    }
    for (const k of keys) seen.set(k.key, firstRow + i);
    return null;
  });
}

/**
 * איזו שורה בקובץ היא שורת הכותרות: בתוך 30 השורות הראשונות — זו שהכי הרבה תאים בה מזוהים ככותרת של השדות (בכל הלשוניות; של הלשונית הזאת שווה יותר).
 * קובץ עם שורות כותרת עליונות ("דוח לקוחות", תאריך, לוגו) — הכותרות באמת מתחילות מאוחר יותר. בלי זיהוי כלל — שורה ראשונה
 * (אחרי שורות של תא אחד בלבד, שהן כותרת עליונה ולא טבלה).
 */
export function detectHeaderRow(kind: ImportKind, rows: string[][]): number {
  const own = new Set(FIELDS[kind].flatMap((f) => f.aliases.map(headerKey)));
  const any = new Set(IMPORT_KINDS.flatMap((k) => FIELDS[k].flatMap((f) => f.aliases.map(headerKey))));
  let best = 0;
  let bestAt = -1;
  rows.slice(0, 30).forEach((r, i) => {
    const keys = r.map(headerKey).filter(Boolean);
    const score = keys.filter((k) => own.has(k)).length * 2 + keys.filter((k) => any.has(k)).length;
    if (score > best) {
      best = score;
      bestAt = i;
    }
  });
  if (bestAt >= 0 && best >= 3) return bestAt;
  const wide = rows.slice(0, 30).findIndex((r) => r.filter((c) => c.trim()).length >= 2);
  return wide >= 0 ? wide : 0;
}

/** ---- קבצים: CSV ---- */

/** תא CSV: מירכאות כשיש פסיק, מירכאה או ירידת שורה. תא שמתחיל בסימן נוסחה מקבל גרש — לא ירוץ כנוסחה ב־Excel */
export function csvCell(v: string): string {
  const safe = /^[=@\t\r]/.test(v) || /^[+-][^\d.\s]/.test(v) ? `'${v}` : v;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export const csvLine = (cells: string[]) => cells.map(csvCell).join(",");

/** BOM בהתחלה, כדי ש־Excel יקרא עברית נכון */
export const CSV_BOM = "﻿";

/** קובץ תבנית: שורת כותרות בלבד, בשפת המסך */
export function templateCsv(kind: ImportKind, label: (k: MessageKey) => string): string {
  return CSV_BOM + csvLine(FIELDS[kind].map((f) => label(f.label))) + "\r\n";
}

/** קובץ שגיאות: העמודות המקוריות של השורה, ומספר השורה והסיבה */
export function errorsCsv(headers: string[], rows: { n: number; cells: string[]; reason: string }[], head: { row: string; reason: string }): string {
  const lines = [csvLine([head.row, head.reason, ...headers])];
  for (const r of rows) lines.push(csvLine([String(r.n), r.reason, ...headers.map((_, i) => r.cells[i] ?? "")]));
  return CSV_BOM + lines.join("\r\n") + "\r\n";
}

/** תוצאת שורה מהשרת */
/** similarTo: שם של לקוח קיים עם אותו שם מנורמל (שם אחר בכתיב) — לא נקלט ולא עודכן; מציעים לאחד כרטיסים במקום ליצור כפיל */
export type RowOutcome = { n: number; status: "added" | "updated" | "skipped"; reason?: string; exists?: boolean; similarTo?: string };
