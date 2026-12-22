/**
 * תצוגה והורדה של קובץ חשבשבת של תעודה אחת, לקליטה ידנית (בעלים 25.11: "תבנה תצוגה - ואפשרות הורדה לצורך קליטה ידנית (עריכה ידנית לפני קליטה)").
 * פונקציות טהורות: טבלת השדות לפי ה־PRM, מה שהקובץ לא יכול לדעת בלי הסוכן (פערים), README וקובץ zip (בלי דחיסה).
 * הקובץ עצמו נבנה בדיוק כמו בקליטה (hashLinesFor + buildHashMove, api/hash-file-preview.ts); כאן לא נבנה אף בית שלו.
 * שמות השדות והפערים — מ־he.ts (hashFile.row.<n>, hashFile.gap.<code>), אותו מקור כמו המסך.
 */
import { he } from "@/lib/i18n/he";
import { isForeign, type HashLine } from "@/lib/mes/hashavshevet";
import { israelYmd, minuteInIsrael } from "@/lib/mes/rules/dates";

/** שדה ברשומה: שורה ב־PRM, מיקום התחלה וסוף (כולל, מ־1), ומה שיושב בו בכל רשומה */
export type HashFileField = { row: number; from: number; to: number; name: string; values: string[] };

/** מה שהסוכן משלים רק בקליטה האוטומטית, מתוך מה שהוא קורא בחשבשבת */
export type HashFileGapCode = "itemKey" | "exportLink" | "orderPrice" | "accountKey" | "rate";
export type HashFileGap = { code: HashFileGapCode; vars: Record<string, string> };

/** שם השדה לשורה ב־PRM, כשיש לו שם (he.ts). ריק — אין */
export function hashRowName(row: number): string {
  return (he as Record<string, string>)[`hashFile.row.${row}`] ?? "";
}

/** מילוי {x} בטקסט (כמו fill של המסך, בלי תלות בו) */
const fillVars = (text: string, vars: Record<string, string>) => text.replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? vars[k]! : all));

/** הפער בעברית, כמו במסך */
export function hashGapText(gap: HashFileGap): string {
  return fillVars((he as Record<string, string>)[`hashFile.gap.${gap.code}`] ?? gap.code, gap.vars);
}

/**
 * טבלת השדות: כל שורה ב־PRM שיש לה מיקום ("from to", לא "0  0"), לפי הסדר ברשומה, והערך שלה בכל רשומה.
 * תו אחד = בית אחד בקובץ (fileText ב־hashavshevet.ts), ולכן החיתוך במחרוזת הוא החיתוך בבתים
 */
export function hashFileFields(doc: string, prm: string): HashFileField[] {
  const rows = prm.split("\r\n");
  const records = doc.split("\r\n").filter((r) => r !== "");
  const fields: HashFileField[] = [];
  rows.forEach((text, i) => {
    if (i === 0 || i >= 87) return;
    const [from, to] = text.trim().split(/\s+/).map(Number);
    if (!from || !to) return;
    fields.push({ row: i + 1, from, to, name: hashRowName(i + 1), values: records.map((r) => r.slice(from - 1, to)) });
  });
  return fields.sort((a, b) => a.from - b.from);
}

/** מק״ט שהסוכן ממיר בחשבשבת כשהוא כתוב שם אחרת (hash-sync.ps1 Get-Have): 254866-524191 → IM#254866/524191 */
export const imKeyOf = (code: string): string => (/^\d+-\d+$/.test(code.trim()) ? `IM#${code.trim().replace("-", "/")}` : "");

/**
 * מה שהקובץ הזה לא יודע, ושהקליטה האוטומטית משלימה מחשבשבת בזמן הריצה (buildHashFiles: itemKeys, baseLines, prices, found).
 * רק מה שנוגע לתעודה הזו. customerNo — מס׳ הלקוח בכרטיס (ריק: בשורה 2 שם הלקוח, כמו ב־hashLinesFor)
 */
export function hashFileGaps(lines: HashLine[], customerNo: string): HashFileGap[] {
  const gaps: HashFileGap[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const key = imKeyOf(l.itemCode);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    gaps.push({ code: "itemKey", vars: { code: l.itemCode.trim(), key } });
  }
  const foreign = lines.some((l) => isForeign(l));
  if (foreign && lines.some((l) => !l.aux)) gaps.push({ code: "exportLink", vars: {} });
  // תעודת יצוא בלי שער בנק ישראל (לא הגיע עכשיו): שורות 21, 27 ו־78 ריקות, ו־Masofon2 לא תקבל את הקובץ. לעולם לא שער 1
  const noRate = [...new Set(lines.filter((l) => isForeign(l) && !(Number(l.rate) > 0)).map((l) => l.currency ?? "USD"))];
  if (noRate.length) gaps.push({ code: "rate", vars: { currency: noRate.join(", ") } });
  // תעודת יצוא נכתבת במחיר 0 בכל מקרה (the owner 24.11): אין מחיר להשלים
  const noPrice = foreign ? [] : [...new Set(lines.filter((l) => !(l.price > 0)).map((l) => l.itemCode.trim() || "—"))];
  if (noPrice.length) gaps.push({ code: "orderPrice", vars: { codes: noPrice.join(", ") } });
  if (!customerNo.trim()) gaps.push({ code: "accountKey", vars: { customer: lines[0]?.customerName ?? "" } });
  return gaps;
}

/** שם קובץ בטוח: 26/P00005 → 26-P00005 */
export const hashFileBase = (docNo: string): string => docNo.trim().replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "note";

/** README לקובץ שירד: איך קולטים, מה לבדוק, ואיך מסמנים אחרי הקליטה */
export function hashFileReadme(p: { docNo: string; customer: string; docType: number; length: number; records: number; guard: string; gaps: HashFileGap[]; fields: HashFileField[]; by: string; at: string }): string {
  const base = hashFileBase(p.docNo);
  const lines = [
    `קובץ חשבשבת לקליטה ידנית — תעודה ${p.docNo} · ${p.customer}`,
    `הורד ע״י ${p.by} · ${p.at}`,
    "",
    `IMOVEIN-${base}.DOC — הרשומות (${p.records}, ${p.length} תווים כל אחת, Windows-1255, CRLF)`,
    `IMOVEIN-${base}.PRM — מיקום כל שדה ברשומה (שורה 1 = אורך הרשומה)`,
    `סוג מסמך ${p.docType}. נבנה באותו קוד של הקליטה האוטומטית.`,
    "",
    "קליטה:",
    "1. משנים את השמות ל־IMOVEIN.DOC ו־IMOVEIN.PRM (חשבשבת קוראת רק את השמות האלה).",
    "2. עורכים לפי הצורך, בעורך ששומר Windows-1255 ולא משנה את אורך הרשומה: כל שדה במקומו לפי ה־PRM, רווחים במקום תווים שנמחקו.",
    "3. שמים את שני הקבצים בתיקיית הקלט של חשבשבת (כללי ← הגדרות ממשקים).",
    "4. בחשבשבת: כללי ← ממשקים - יבוא נתוני מלאי ← יבוא תנועות מלאי ← יבוא מקובץ טקסט.",
    "5. אחרי שנקלט: ב־GOLD FLOW, לשונית חשבשבת, מסמנים את התעודה \"כבר בחשבשבת\". עד אז היא ממתינה, והקליטה האוטומטית עלולה לשלוח אותה;",
    "   הסוכן בודק אם יש כבר בחשבשבת מסמך במספר שלה, ולא קולט פעמיים.",
    "",
    "ההורדה לא סימנה את התעודה כנשלחה ולא שינתה בה דבר. נרשמה שורה אחת ביומן התעודה.",
  ];
  if (p.guard.trim()) lines.push("", "הבדיקה לפני השליחה:", `# ${p.guard.trim()}`);
  if (p.gaps.length) {
    lines.push("", "מה הקובץ הזה לא יודע (בקליטה האוטומטית הסוכן משלים מחשבשבת):");
    for (const g of p.gaps) lines.push(`# ${hashGapText(g)}`);
  }
  lines.push("", "השדות (שורה ב־PRM · מיקום · שם · ערך ברשומה 1):");
  for (const f of p.fields) lines.push(`${String(f.row).padStart(2, " ")} · ${f.from}-${f.to} · ${f.name || "—"} · [${(f.values[0] ?? "").trimEnd()}]`);
  return `${lines.join("\r\n")}\r\n`;
}

/* ───────────── zip בלי דחיסה (stored), כמו שכל Windows פותח ───────────── */

let CRC_TABLE: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** קובץ zip עם הקבצים כמו שהם (method 0). שמות ASCII בלבד */
export function zipStore(files: { name: string; bytes: Uint8Array }[], when = new Date()): Uint8Array {
  // שעון ישראל, דרך rules/dates.ts (לא שעון השרת): היום מ־israelYmd, השעה והדקה מ־minuteInIsrael
  const [y, mo, d] = israelYmd(when).split("-").map(Number) as [number, number, number];
  const minute = minuteInIsrael(when);
  const dosTime = ((Math.floor(minute / 60) & 31) << 11) | ((minute % 60 & 63) << 5) | (Math.floor(when.getUTCSeconds() / 2) & 31);
  const dosDate = (((y - 1980) & 127) << 9) | ((mo & 15) << 5) | (d & 31);
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = new TextEncoder().encode(f.name);
    const crc = crc32(f.bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, f.bytes.length, true);
    local.setUint32(22, f.bytes.length, true);
    local.setUint16(26, name.length, true);
    local.setUint16(28, 0, true);
    const head = new DataView(new ArrayBuffer(46));
    head.setUint32(0, 0x02014b50, true);
    head.setUint16(4, 20, true);
    head.setUint16(6, 20, true);
    head.setUint16(8, 0, true);
    head.setUint16(10, 0, true);
    head.setUint16(12, dosTime, true);
    head.setUint16(14, dosDate, true);
    head.setUint32(16, crc, true);
    head.setUint32(20, f.bytes.length, true);
    head.setUint32(24, f.bytes.length, true);
    head.setUint16(28, name.length, true);
    head.setUint32(42, offset, true);
    parts.push(new Uint8Array(local.buffer), name, f.bytes);
    central.push(new Uint8Array(head.buffer), name);
    offset += 30 + name.length + f.bytes.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let at = 0;
  for (const p of all) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
