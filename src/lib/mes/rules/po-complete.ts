/**
 * האם נקלטו כל השורות של המסמך (19.11.2026, לקוח ה PO26000104: נקלטו 5 מתוך 8 שורות, והקריאה התקבלה בלי שום בדיקה כי "יש שורות").
 *
 * מול מה נספר:
 * • rows — מספרי השורות שבמסמך (עמודת "שורה" של Priority: כל שורת פריט נגמרת במק״ט ואחריו מספר השורה). רק כשהמספרים רצופים 1..N.
 * • totals — מספר שורות הסכום בטבלה (סכום, מחיר ליחידה, ש״ח): כשאין מספרי שורות.
 * • gate — כמה פריטים מנה השער (xAI) באותו מייל. ניחוש של מודל: רק הערה, לא חוסם.
 * חסרות שורות = נקלטו פחות ממה שבמסמך. יותר שורות ממה שנספר אינו פער (ערכה שנפרדת לשתי שורות, שורת חיוב).
 * הסכום (rules/po-totals.ts) נבדק בנפרד; כאן רק מספר השורות.
 *
 * הספירה נעשית על מה שנקרא מהמסמך, לפני הכללים של הלקוח (לקוח ה מסכמת שורות כפולות, לקוח ב מאחדת הדפסה וגימור).
 * טהור: לא ניגש למסד.
 */
export type LinesCheck = {
  /** false — חסרות שורות מול המסמך */
  ok: boolean;
  /** כמה שורות נקראו */
  found: number;
  /** כמה שורות יש במסמך. null — לא ידוע */
  expected: number | null;
  by: "rows" | "totals" | "gate" | "";
  note: string;
};

export const LINES_NOTE = "נקלטו";
const BY_LABEL: Record<Exclude<LinesCheck["by"], "">, string> = { rows: "לפי מספרי השורות במסמך", totals: "לפי שורות הסכום במסמך", gate: "לפי מה שזוהה במייל" };

/** מספר השורה הגבוה במסמך: שורות טקסט שנגמרות במק״ט ואחריו מספר, כשהמספרים רצופים 1..N (N ≥ 2). 0 — אין */
export function rowNumbers(text: string | null | undefined): number {
  const seen = new Set<number>();
  for (const m of String(text ?? "").matchAll(/(?:^|[\s*])(?:[A-Z][A-Z0-9-]{3,}|\d{4,})\*?[ \t]+(\d{1,3})[ \t]*$/gm)) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 300) seen.add(n);
  }
  if (seen.size < 2) return 0;
  const max = Math.max(...seen);
  return seen.size === max ? max : 0;
}

/** כמה שורות סכום יש בטבלה: "2,500.00 0.500 ש״ח …" בתחילת שורה */
export function rowTotals(text: string | null | undefined): number {
  return [...String(text ?? "").matchAll(/^[ \t]*\d[\d,]*\.\d{2}[ \t]+\d+\.\d{2,4}[ \t]+ש["״]?ח/gm)].length;
}

export function linesNote(found: number, expected: number, by: Exclude<LinesCheck["by"], "">): string {
  return `${LINES_NOTE} ${found} מתוך ${expected} שורות (${BY_LABEL[by]}). להשלים את השורות החסרות לפני הפתיחה`;
}
export const isLinesNote = (note: string) => new RegExp(`^${LINES_NOTE} \\d+ מתוך \\d+ שורות`).test(note.trimStart());

/** found — כמה שורות נקראו מהמסמך (לפני איחוד / סיכום של הלקוח) */
export function linesCheck(found: number, text: string | null | undefined, gateItems = 0): LinesCheck {
  const rows = rowNumbers(text);
  const totals = rows ? 0 : rowTotals(text);
  const expected = rows || (totals >= 2 ? totals : 0);
  const by: LinesCheck["by"] = rows ? "rows" : expected ? "totals" : "";
  if (expected && found < expected) return { ok: false, found, expected, by, note: linesNote(found, expected, by as "rows" | "totals") };
  if (expected) return { ok: true, found, expected, by, note: "" };
  return gateCheck({ ok: true, found, expected: null, by: "", note: "" }, gateItems);
}

/** השער מנה יותר פריטים ממה שנקלט, והמסמך עצמו לא אמר כמה שורות יש בו */
export function gateCheck(check: LinesCheck | undefined, gateItems: number): LinesCheck {
  const base = check ?? { ok: true, found: 0, expected: null, by: "" as const, note: "" };
  if (base.expected !== null || gateItems < 2 || base.found >= gateItems || base.found === 0) return base;
  return { ok: false, found: base.found, expected: gateItems, by: "gate", note: linesNote(base.found, gateItems, "gate") };
}

export type CatalogCard = { itemCode: string; barcode: string; customerCode: string };
type CodeLine = { itemCode: string; barcode: string; customerItemCode?: string };
const norm = (v: string | null | undefined) => String(v ?? "").trim().toUpperCase();

/**
 * המק״ט של שורה הוא הקוד שיש לו כרטיס בקטלוג (בעלים 19.11.2026, לקוח ה): בפריטי המותג של לקוח ה הכרטיס ב־GOLD FLOW ובחשבשבת
 * הוא הברקוד (7290016897166), והמק״ט של הלקוח (BXADB040) לא קיים באף מערכת; ב־Yesh / מעולה הכרטיס הוא ה־BX.
 * הסדר: המק״ט שנקרא → הברקוד שנקרא → כרטיס שהמק״ט של הלקוח רשום בו → כרטיס שהברקוד רשום בו. אין כרטיס — נשאר מה שנקרא.
 * כשהמק״ט מתחלף, המק״ט של הלקוח נשמר בשדה שלו (customerItemCode), לזיהוי בפעם הבאה.
 */
export function codeByCard<T extends CodeLine>(line: T, cards: CatalogCard[]): T {
  const code = norm(line.itemCode);
  const bar = norm(line.barcode);
  if (!code || code === "—" || cards.some((c) => norm(c.itemCode) === code)) return line;
  const hit =
    (bar ? cards.find((c) => norm(c.itemCode) === bar) : undefined) ??
    cards.find((c) => norm(c.customerCode) === code) ??
    (bar ? cards.find((c) => norm(c.barcode) === bar) : undefined);
  if (!hit || norm(hit.itemCode) === code) return line;
  return { ...line, itemCode: hit.itemCode.trim(), customerItemCode: String(line.customerItemCode ?? "").trim() || line.itemCode.trim() };
}
