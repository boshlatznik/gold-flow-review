/**
 * קליטת תעודות חתומות מקובץ PDF אחד (הבעלים 7.12: "אסרוק את כל התעודות שנחתמו בשבוע לקובץ אחד, והמערכת תשייך כל תעודה למקומה").
 *
 * כל עמוד מזוהה לפי הסדר:
 *   1. ה־QR שבתחתית התעודה (/n/<code>, rules/sign-code.ts) — מפוענח מתמונת העמוד בדפדפן;
 *   2. אחרת מספר התעודה המודפס (M00123/26 או 26/M00123) משכבת הטקסט של ה־PDF;
 *   3. אחרת "לא זוהה" — המשתמש בוחר את התעודה ביד.
 * עמודים רצופים של אותה תעודה (מקור + העתק) הם קבוצה אחת. כאן רק כללים טהורים: בלי מסד ובלי דפדפן.
 * הקליטה עצמה היא receiveSignedNote הקיים (אותו מסלול של "קליטת חתומה"), תעודה אחר תעודה.
 */
import { readSignCode } from "@/lib/mes/rules/sign-code";

/** עד כמה עמודים בקובץ אחד (הבעלים: "עד כ־100") */
export const MAX_IMPORT_PAGES = 120;

export type PageRead = { qr: string[]; text: string };
export type PageKey = { source: "qr" | "text" | "none"; code: string; docNo: string };

/** "26/M00123" מתוך מה שמודפס: M00123/26, M 00123 / 26, 26/M00123. אחרת "" */
const DOC_SHOWN = /\b([MP])\s?0*(\d{1,6})\s?\/\s?(\d{2})\b/g;
const DOC_STORED = /\b(\d{2})\s?\/\s?([MP])\s?(\d{5})\b/g;

function stored(series: string, num: string, year: string): string {
  return `${year}/${series}${num.padStart(5, "0")}`;
}

/** כל מספרי התעודות שבטקסט, בצורה שבמסד (26/M00123), בלי כפילויות */
export function docNosInText(text: string): string[] {
  const out = new Set<string>();
  const t = text.replace(/[‎‏‪-‮⁦-⁩]/g, "");
  for (const m of t.matchAll(DOC_SHOWN)) out.add(stored(m[1]!, m[2]!, m[3]!));
  for (const m of t.matchAll(DOC_STORED)) out.add(stored(m[2]!, m[3]!, m[1]!));
  return [...out];
}

/** מה מזהה את העמוד. QR קודם; מספר תעודה רק כשיש בדיוק אחד (שני מספרים בעמוד = לא בטוח, לבחירה ביד) */
export function pageKey(page: PageRead): PageKey {
  const codes = [...new Set(page.qr.map(readSignCode).filter(Boolean))];
  if (codes.length === 1) return { source: "qr", code: codes[0]!, docNo: "" };
  const nos = docNosInText(page.text);
  if (codes.length === 0 && nos.length === 1) return { source: "text", code: "", docNo: nos[0]! };
  return { source: "none", code: "", docNo: "" };
}

export type PageGroup = { pages: number[]; key: PageKey };

const sameKey = (a: PageKey, b: PageKey) =>
  a.source !== "none" && b.source !== "none" && ((a.code && a.code === b.code) || (a.docNo && a.docNo === b.docNo));

/** עמודים רצופים של אותה תעודה = קבוצה אחת. עמוד שלא זוהה עומד לבדו. pages = מספרי עמודים מ־1 */
export function groupPages(keys: PageKey[]): PageGroup[] {
  const groups: PageGroup[] = [];
  keys.forEach((key, i) => {
    const last = groups[groups.length - 1];
    if (last && sameKey(last.key, key)) {
      last.pages.push(i + 1);
      // QR מנצח טקסט: קבוצה שעמוד אחד שלה זוהה ב־QR — מקורה QR
      if (key.source === "qr" && last.key.source === "text") last.key = { ...key, docNo: last.key.docNo };
      return;
    }
    groups.push({ pages: [i + 1], key: { ...key } });
  });
  return groups;
}

/** תעודה כפי שהשרת מצא אותה (api/signed-import.ts signedImportLookup) */
export type FoundNote = {
  id: string;
  docNo: string;
  customer: string;
  status: string;
  kind: string;
  signed: boolean;
  signCode: string;
};

export type Lookup = {
  notes: FoundNote[];
  /** קודי QR שקיימים במפעל אחר (בלי שום פרט מעבר לזה) */
  otherPlant: string[];
};

export type Refusal = "" | "notFound" | "otherPlant" | "cancelled" | "draft" | "signed" | "notNote" | "duplicate" | "unknown";

export type ReviewRow = {
  /** מזהה השורה במסך */
  key: string;
  pages: number[];
  source: "qr" | "text" | "manual" | "none";
  note: FoundNote | null;
  refusal: Refusal;
  /** שורה אחרת עם אותה תעודה (הראשונה נשארת, השאר "כפולה") */
  duplicateOf: string;
  checked: boolean;
};

/** האם אפשר לקלוט לתעודה הזו, ואם לא — למה. אותם תנאים כמו receiveSignedNote (issued, בלי קובץ חתום) */
export function refusalOf(note: FoundNote | null): Refusal {
  if (!note) return "notFound";
  if (note.kind && note.kind !== "note") return "notNote";
  if (note.status === "cancelled") return "cancelled";
  if (note.status === "draft") return "draft";
  if (note.status === "shipped" || note.signed) return "signed";
  if (note.status !== "issued") return "signed";
  return "";
}

function findNote(lookup: Lookup, key: PageKey): FoundNote | null {
  if (key.code) return lookup.notes.find((n) => n.signCode === key.code) ?? null;
  if (key.docNo) return lookup.notes.find((n) => n.docNo === key.docNo) ?? null;
  return null;
}

/** שורות המסך: אחת לכל קבוצה. מסומנת מראש רק התאמה בטוחה (QR / טקסט) שאפשר לקלוט, ולא כפולה */
export function reviewRows(groups: PageGroup[], lookup: Lookup): ReviewRow[] {
  const rows: ReviewRow[] = groups.map((g, i) => {
    const key = `g${i + 1}`;
    if (g.key.source === "none") return { key, pages: g.pages, source: "none", note: null, refusal: "unknown", duplicateOf: "", checked: false };
    const note = findNote(lookup, g.key);
    let refusal = refusalOf(note);
    if (!note && g.key.code && lookup.otherPlant.includes(g.key.code)) refusal = "otherPlant";
    return { key, pages: g.pages, source: g.key.source, note, refusal, duplicateOf: "", checked: false };
  });
  return settleRows(rows);
}

/** אחרי כל שינוי (בחירה ידנית): כפולות מחדש, ומה מסומן. בחירה של המשתמש נשמרת כשהשורה עדיין תקינה */
export function settleRows(rows: ReviewRow[], keepChecks = false): ReviewRow[] {
  const first = new Map<string, string>();
  return rows.map((row) => {
    let duplicateOf = "";
    if (row.note) {
      const seen = first.get(row.note.id);
      if (seen) duplicateOf = seen;
      else first.set(row.note.id, row.key);
    }
    const refusal: Refusal = duplicateOf ? "duplicate" : row.refusal === "duplicate" ? refusalOf(row.note) : row.refusal;
    const ok = refusal === "" && Boolean(row.note);
    const checked = ok && (keepChecks ? row.checked : row.source !== "none");
    return { ...row, duplicateOf, refusal, checked };
  });
}

/** בחירה ידנית של תעודה לשורה (עמוד שלא זוהה, או תיקון התאמה) */
export function pickNote(rows: ReviewRow[], key: string, note: FoundNote): ReviewRow[] {
  const next = rows.map((r) => (r.key === key ? { ...r, note, source: "manual" as const, refusal: refusalOf(note), checked: refusalOf(note) === "" } : r));
  return settleRows(next, true);
}

export type ImportSummary = { attached: number; refused: number; manual: number };

/** הספירה שמוצגת מעל הטבלה: כמה ייקלטו, כמה נדחו, כמה לבחירה ביד */
export function summarize(rows: ReviewRow[]): ImportSummary {
  return {
    attached: rows.filter((r) => r.checked).length,
    refused: rows.filter((r) => r.note && r.refusal !== "").length + rows.filter((r) => !r.note && r.refusal !== "unknown").length,
    manual: rows.filter((r) => !r.note && r.refusal === "unknown").length,
  };
}

/** קודים ומספרים לשאול עליהם את השרת */
export function lookupKeys(groups: PageGroup[]): { codes: string[]; docNos: string[] } {
  const codes = new Set<string>();
  const docNos = new Set<string>();
  for (const g of groups) {
    if (g.key.code) codes.add(g.key.code);
    if (g.key.docNo) docNos.add(g.key.docNo);
  }
  return { codes: [...codes].slice(0, 200), docNos: [...docNos].slice(0, 200) };
}
