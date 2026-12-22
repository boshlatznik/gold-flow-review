/**
 * קריאת קובץ לייבוא ההתקנה, בדפדפן (/setup/import): CSV, Excel (xlsx) או טקסט מודבק. הקובץ לא נשלח לשרת — רק שורות ממופות, בחבילות.
 * הקריאה בחתיכות עם הפסקה בין חתיכה לחתיכה, כדי שהמסך לא יקפא על 20,000 שורות; xlsx נפתח עם DecompressionStream
 * ואותו פענוח של הגיליונות כמו בשרת (xlsx-sheets.ts).
 *
 * לא עושה: לא ממפה עמודות (rules/data-import.ts) ולא שולח לשרת (api/data-import.ts).
 */
import { detectHeaderRow, MAX_FILE_BYTES, MAX_ROWS, type ImportKind } from "@/lib/mes/rules/data-import";
import { mergesOf, parseRowXml, rowXmls, workbookOf, zipEntries } from "./xlsx-sheets";

/** שורה ראשונה = כותרות, ואחריה השורות. n = מספר השורה בקובץ (כותרת = 1) */
export type TextEncoding = "utf-8" | "windows-1255" | "utf-16le" | "utf-16be";

/**
 * firstRow — מספר השורה בקובץ של שורת הנתונים הראשונה (שורת כותרות אחרי כמה שורות עליונות — יותר מ־2).
 * encoding / sample — רק בקובץ טקסט: איך פוענח, ושלוש השורות הראשונות כפי שנקראו, לבדיקה עין ("העברית נראית נכון?")
 */
export type ParsedTable = { sheet: string; headers: string[]; rows: string[][]; sheets: string[]; firstRow?: number; encoding?: TextEncoding; sample?: string[][] };

/** מגבלה שנשברה — הקורא מתרגם לפי ה־code */
export class ParseError extends Error {
  code: "empty" | "tooBig" | "tooMany" | "notXlsx" | "noSheet";
  constructor(code: ParseError["code"], message = code) {
    super(message);
    this.code = code;
  }
}

const CHUNK = 1000;
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/** טקסט CSV / TSV (מהדבקה מ־Excel — טאבים): מזהה מפריד, מירכאות, ירידת שורה בתוך תא. בחתיכות */
export async function parseDelimited(text: string, onProgress?: (done: number) => void): Promise<string[][]> {
  const src = text.replace(/^\uFEFF/, "");
  const first = src.slice(0, src.search(/\r?\n/) < 0 ? src.length : src.search(/\r?\n/));
  const count = (ch: string) => first.split(ch).length - 1;
  const delim = [",", "\t", ";"].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ",");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let sinceTick = 0;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === "") quoted = true;
    else if (ch === delim) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(cell);
      cell = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      if (rows.length > MAX_ROWS + 1) throw new ParseError("tooMany");
      if (++sinceTick >= CHUNK) {
        sinceTick = 0;
        onProgress?.(rows.length);
        await tick();
      }
    } else cell += ch;
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  if (rows.length > MAX_ROWS + 1) throw new ParseError("tooMany");
  return rows;
}

/** קוד הקידוד: BOM של UTF-16 (Excel "Unicode Text") מזוהה מעצמו; אחרת UTF-8 תקין, ואם לא — Windows-1255 (CSV של Excel בעברית) */
export function detectEncoding(buf: ArrayBuffer): TextEncoding {
  const b = new Uint8Array(buf, 0, Math.min(buf.byteLength, 4));
  if (b[0] === 0xff && b[1] === 0xfe) return "utf-16le";
  if (b[0] === 0xfe && b[1] === 0xff) return "utf-16be";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(buf);
    return "utf-8";
  } catch {
    return "windows-1255";
  }
}

/** הטקסט בקידוד שנבחר (או שזוהה). UTF-8 "בכוח" (כשהמשתמש בחר בו ובקובץ בתים לא תקינים) מציג � במקום שגיאה */
export function decodeAs(buf: ArrayBuffer, enc: TextEncoding): string {
  return new TextDecoder(enc).decode(buf);
}

/** קובץ טקסט: הקידוד שזוהה, ואם נבחר אחר — הוא */
export function decodeText(buf: ArrayBuffer, force?: TextEncoding): string {
  return decodeAs(buf, force ?? detectEncoding(buf));
}

/**
 * נראית עברית תקינה? לא כשיש סימן החלפה (�); לא כשיש יותר אותיות לטינית מודגשות (Ã é...) מאותיות עבריות; ולא כשאין אף אות עברית
 * ויש גרש עברי (׳ — הבית D7 של UTF-8 כשהוא נקרא כ־Windows-1255, כך נראית כל אות עברית שנקראה בקידוד הלא נכון).
 */
export function looksRight(text: string): boolean {
  if (!/[\u0080-\uffff]/.test(text)) return true;
  if (text.includes("\uFFFD")) return false;
  const hebrew = (text.match(/[\u05d0-\u05ea]/g) ?? []).length;
  const latin = (text.match(/[\u00c0-\u00ff]/g) ?? []).length;
  if (hebrew === 0 && /[\u05f0-\u05f4]/.test(text)) return false;
  return hebrew >= latin;
}

async function inflateRaw(raw: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([raw as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** גיליונות xlsx: שם ← שורות (תאים כטקסט). הגיליון הראשון נפתח, השאר רק בשמם */
export async function parseXlsx(buf: ArrayBuffer, pick?: string, onProgress?: (done: number) => void): Promise<{ sheet: string; sheets: string[]; rows: string[][] }> {
  let entries;
  try {
    entries = zipEntries(new Uint8Array(buf));
  } catch {
    throw new ParseError("notXlsx");
  }
  const dec = new TextDecoder();
  const files = new Map<string, string>();
  for (const e of entries) {
    if (!/^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)$/.test(e.name)) continue;
    if (e.method === 0) files.set(e.name, dec.decode(e.raw));
    else if (e.method === 8) files.set(e.name, dec.decode(await inflateRaw(e.raw)));
  }
  const book = workbookOf((name) => files.get(name) ?? "");
  if (!book.sheets.length) throw new ParseError("noSheet");
  const sheet = book.sheets.find((s) => s.name === pick) ?? book.sheets[0]!;
  const xmls = rowXmls(sheet.xml);
  const found: { r: number; c: string[] }[] = [];
  for (let from = 0; from < xmls.length; from += CHUNK) {
    for (const x of xmls.slice(from, from + CHUNK)) {
      const r = parseRowXml(x, book.shared);
      if (r) found.push({ r: r.r, c: r.c.map((c) => c.trim()) });
    }
    if (found.length > MAX_ROWS + 1) throw new ParseError("tooMany");
    onProgress?.(found.length);
    await tick();
  }
  // תאים ממוזגים: הערך נמצא רק בתא הראשון — ממלאים כלפי מטה לשורות שמתחתיו (שם לקוח ממוזג על כמה שורות של כתובות)
  const byNo = new Map(found.map((f) => [f.r, f.c]));
  for (const m of mergesOf(sheet.xml)) {
    const v = byNo.get(m.r1)?.[m.c1] ?? "";
    if (!v) continue;
    for (let r = m.r1 + 1; r <= m.r2; r++) {
      const row = byNo.get(r);
      if (!row) continue;
      for (let c = m.c1; c <= m.c2; c++) if (!row[c]) row[c] = v;
      for (let c = 0; c < row.length; c++) row[c] ??= "";
    }
  }
  const rows = found.map((f) => Array.from(f.c, (x) => x ?? ""));
  return { sheet: sheet.name, sheets: book.sheets.map((s) => s.name), rows };
}

/**
 * שורות → כותרות + שורות נתונים. שורות קצרות מהכותרות מתמלאות; שורת כותרת ריקה / בלי נתונים — שגיאה.
 * עם kind: שורת הכותרות מזוהה (detectHeaderRow) — שורות עליונות לפניה ("דוח לקוחות", תאריך) נזרקות, ו־firstRow מצביע על השורה הנכונה בקובץ
 */
export function tableOf(sheet: string, sheets: string[], all: string[][], kind?: ImportKind): ParsedTable {
  const at = kind ? detectHeaderRow(kind, all) : 0;
  const [head, ...rows] = all.slice(at);
  if (!head || !rows.length) throw new ParseError("empty");
  if (rows.length > MAX_ROWS) throw new ParseError("tooMany");
  const width = Math.max(head.length, ...rows.map((r) => r.length));
  const headers = Array.from({ length: width }, (_, i) => (head[i] ?? "").trim());
  return { sheet, sheets, headers, rows: rows.map((r) => Array.from({ length: width }, (_, i) => (r[i] ?? "").trim())), firstRow: at + 2 };
}

export type ParseOpts = { kind?: ImportKind; encoding?: TextEncoding };

async function textTable(buf: ArrayBuffer, opts: ParseOpts, onProgress?: (done: number) => void): Promise<ParsedTable> {
  const encoding = opts.encoding ?? detectEncoding(buf);
  const rows = await parseDelimited(decodeAs(buf, encoding), onProgress);
  return { ...tableOf("", [], rows, opts.kind), encoding, sample: rows.slice(0, 4).map((r) => r.slice(0, 8)) };
}

/** קובץ שנבחר: CSV / TSV / TXT / xlsx לפי הסיומת. encoding — הבחירה של המשתמש ב"העברית נראית נכון?" (קבצי טקסט בלבד) */
export async function parseFile(file: File, pick?: string, onProgress?: (done: number) => void, opts: ParseOpts = {}): Promise<ParsedTable> {
  if (file.size > MAX_FILE_BYTES) throw new ParseError("tooBig");
  if (!file.size) throw new ParseError("empty");
  const buf = await file.arrayBuffer();
  if (/\.xlsx$/i.test(file.name) || (buf.byteLength > 4 && new DataView(buf).getUint32(0, true) === 0x04034b50)) {
    const book = await parseXlsx(buf, pick, onProgress);
    return tableOf(book.sheet, book.sheets, book.rows, opts.kind);
  }
  return textTable(buf, opts, onProgress);
}

/** טקסט שהודבק (מ־Excel: טאבים) */
export async function parsePasted(text: string, onProgress?: (done: number) => void, opts: ParseOpts = {}): Promise<ParsedTable> {
  if (!text.trim()) throw new ParseError("empty");
  return tableOf("", [], await parseDelimited(text, onProgress), opts.kind);
}
