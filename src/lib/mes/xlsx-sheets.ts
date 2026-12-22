/**
 * קריאת קובץ Excel (xlsx) בלי ספריות, החלק שלא תלוי בשרת: קובץ xlsx הוא zip של קבצי XML. כאן — רשימת הקבצים שב־zip
 * (בלי לפתוח אותם) ופענוח הגיליונות והשורות מה־XML. פתיחת הדחיסה נעשית אצל הקורא: בשרת `node:zlib` (xlsx.server.ts),
 * בדפדפן `DecompressionStream` (import-parse.ts) — כך אותו פענוח משרת את קריאת מיקומי המבלטים ואת ייבוא ההתקנה.
 *
 * לא עושה: לא מחשב נוסחאות ולא קורא עיצוב — רק ערכים.
 */

export type SheetRow = { r: number; c: string[] };
export type ZipEntry = { name: string; method: number; raw: Uint8Array };

/** הקבצים שבתוך ה־zip לפי הספרייה המרכזית (לא כותרות מקומיות חלקיות), עדיין דחוסים */
export function zipEntries(buf: Uint8Array): ZipEntry[] {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const utf8 = new TextDecoder("utf-8");
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("זה לא קובץ Excel (xlsx)");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = utf8.decode(buf.subarray(p + 46, p + 46 + nameLen));
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    out.push({ name, method, raw: buf.subarray(start, start + size) });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, "&");

const colIndex = (ref: string) => {
  let n = 0;
  for (const ch of ref.replace(/\d+/g, "")) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

export type Workbook = { shared: string[]; sheets: { name: string; xml: string }[] };

/** הגיליונות (השם וה־XML) ומחרוזות המשותפות. `text` מחזיר את תוכן הקובץ שב־zip לפי שמו ("" כשאין) */
export function workbookOf(text: (name: string) => string): Workbook {
  const shared: string[] = [];
  for (const si of text("xl/sharedStrings.xml").match(/<si>[\s\S]*?<\/si>/g) ?? []) {
    shared.push([...si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((m) => decode(m[1]!)).join(""));
  }
  const rels = Object.fromEntries(
    [...text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship [^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)].map((m) => [m[1]!, m[2]!]),
  );
  const sheets: Workbook["sheets"] = [];
  for (const m of text("xl/workbook.xml").matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const target = (rels[m[2]!] ?? "").replace(/^\/?xl\//, "");
    sheets.push({ name: decode(m[1]!), xml: text(`xl/${target}`) });
  }
  return { shared, sheets };
}

/** שורות ה־XML של גיליון (טקסט גולמי), לפענוח בחתיכות */
export const rowXmls = (xml: string): string[] => xml.match(/<row[^>]*>[\s\S]*?<\/row>/g) ?? [];

/** שורה אחת מה־XML שלה. שורה ריקה — null */
export function parseRowXml(r: string, shared: string[]): SheetRow | null {
  const rowNo = Number(/<row[^>]*\br="(\d+)"/.exec(r)?.[1] ?? 0);
  const cells: string[] = [];
  for (const c of r.match(/<c [^>]*?(?:\/>|>[\s\S]*?<\/c>)/g) ?? []) {
    const ref = /\br="([A-Z]+\d+)"/.exec(c)?.[1];
    const t = /\bt="([^"]+)"/.exec(c)?.[1];
    const v = /<v>([\s\S]*?)<\/v>/.exec(c)?.[1];
    const is = /<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>/.exec(c)?.[1];
    let val = "";
    if (t === "s" && v !== undefined) val = shared[Number(v)] ?? "";
    else if (t === "inlineStr") val = decode(is ?? "");
    else if (v !== undefined) val = decode(v);
    if (ref && val !== "") cells[colIndex(ref)] = val;
  }
  const filled = Array.from(cells, (x) => x ?? "");
  return filled.some((x) => x.trim() !== "") ? { r: rowNo, c: filled } : null;
}

export type Merge = { r1: number; c1: number; r2: number; c2: number };

/** תאים ממוזגים של גיליון (`<mergeCell ref="A2:A5"/>`): טווחים של שורה ועמודה, מ־0 בעמודות ומ־1 בשורות */
export function mergesOf(sheetXml: string): Merge[] {
  const out: Merge[] = [];
  for (const m of sheetXml.matchAll(/<mergeCell\b[^>]*\bref="([A-Z]+)(\d+):([A-Z]+)(\d+)"/g)) {
    out.push({ r1: Number(m[2]), c1: colIndex(m[1]!), r2: Number(m[4]), c2: colIndex(m[3]!) });
  }
  return out;
}

/** כל הגיליונות בבת אחת (שרת) */
export function sheetsFromText(text: (name: string) => string): Record<string, SheetRow[]> {
  const { shared, sheets } = workbookOf(text);
  const out: Record<string, SheetRow[]> = {};
  for (const s of sheets) out[s.name] = rowXmls(s.xml).flatMap((r) => parseRowXml(r, shared) ?? []);
  return out;
}
