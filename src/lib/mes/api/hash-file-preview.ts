/**
 * הקובץ של תעודה אחת לחשבשבת — תצוגה והורדה לקליטה ידנית (בעלים 25.11: "תבנה תצוגה - ואפשרות הורדה לצורך קליטה ידנית (עריכה ידנית לפני קליטה)").
 * • previewHashFile: מה הקליטה האוטומטית הייתה כותבת לתעודה (גם מוחזקת, גם תעודת יצוא — מסמך 135, ש"ח, מחיר 0): הרשומות, ה־PRM, טבלת השדות,
 *   מה שרק הסוכן יודע (פערים) והסיבה שהבדיקה לפני השליחה שמרה (hash_guard). קריאה בלבד: לא נרשם כלום.
 * • downloadHashFile: אותו קובץ ב־zip (IMOVEIN-<תעודה>.DOC / .PRM ב־Windows-1255, ו־README.txt). התעודה לא מסומנת נשלחה ולא משתנה;
 *   שורה אחת ביומן שלה. אחרי קליטה ידנית מסמנים "כבר בחשבשבת" (markHashSent), והסוכן ממילא בודק שאין מסמך במספר שלה.
 * בעלים ואדמיניסטרציה, כמו resendHashNote. הבנייה — hashLinesFor + prepareNote + buildHashMove, בדיוק כמו exportHash ו־buildHashFiles, בלי מה שהסוכן קורא מחשבשבת.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { buildHashMove, DOC_TYPE, encode1255, EXPORT_DOC_TYPE, isForeign, PriceDoesNotFit, type HashLine } from "@/lib/mes/hashavshevet";
import { boiRateUrl, parseBoiRates, rateOn, type BoiRate } from "@/lib/mes/rules/boi-rate";
import { hashFileBase, hashFileFields, hashFileGaps, hashFileReadme, zipStore, type HashFileField, type HashFileGap } from "@/lib/mes/rules/hash-file-preview";
import { addDaysYmd, fmtDateTime, israelYmd } from "@/lib/mes/rules/dates";
import { MesError, obj, requireMember, requireRole, settle, str } from "./core";
import type { Result } from "./core";
import { prepareNote } from "@/lib/mes/rules/hash-fit";
import { hashLinesFor } from "./delivery";
import { logDeliveryEvent } from "./delivery-desk";

export type HashFilePreview = {
  id: string;
  docNo: string;
  customer: string;
  /** 21 תעודת משלוח סוכן · 135 תעודת משלוח יצוא סוכן */
  docType: number;
  /** אורך הרשומה (שורה 1 ב־PRM) ומספר הרשומות */
  length: number;
  records: number;
  /** הטקסט כמו שהוא בקובץ (CRLF) */
  doc: string;
  prm: string;
  fields: HashFileField[];
  gaps: HashFileGap[];
  /** מה הבדיקה לפני השליחה שמרה על התעודה (deliveries.hash_guard): למה היא מוחזקת */
  guard: string;
  /** כבר סומנה נשלחה (hash_sent_at) */
  sent: boolean;
  /** הבתים לקובץ, Windows-1255 ב־base64 (encode1255), כמו הקבצים של הקליטה האוטומטית */
  docB64: string;
  prmB64: string;
};

export type HashFileDownload = { name: string; zip: string; files: string[] };

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");

/**
 * תעודת יצוא: השער של בנק ישראל ליום התעודה, כמו בקליטה האוטומטית (hash-sync.server.ts boiRatesFor + rateOn) — כדי שהקובץ שירד יהיה הקובץ
 * שנשלח (מטבע ההזמנה + שער, 25.11). בנק ישראל לא ענה: השורה בלי שער, והמסך / README אומרים זאת (hashFileGaps "rate"). לעולם לא שער 1
 */
async function withBoiRate(lines: HashLine[]): Promise<HashLine[]> {
  const abroad = lines.filter((l) => isForeign(l) && (l.currency ?? "ILS") !== "ILS" && !(Number(l.rate) > 0));
  if (!abroad.length) return lines;
  const rates = new Map<string, BoiRate[]>();
  for (const currency of new Set(abroad.map((l) => l.currency!))) {
    const dates = abroad.filter((l) => l.currency === currency).map((l) => (l.date || israelYmd()).slice(0, 10)).sort();
    try {
      const res = await fetch(boiRateUrl(currency, addDaysYmd(dates[0]!, -14), dates.at(-1)!), { signal: AbortSignal.timeout(8000) });
      if (res.ok) rates.set(currency, parseBoiRates(await res.text()));
    } catch {
      // בלי שער: hashFileGaps אומר זאת
    }
  }
  return lines.map((l) => {
    if (!abroad.includes(l)) return l;
    const rate = rateOn(rates.get(l.currency!) ?? [], (l.date || israelYmd()).slice(0, 10))?.rate;
    return rate ? { ...l, rate } : l;
  });
}

/** הקובץ של התעודה, כמו שהקליטה האוטומטית בונה אותו — בלי מה שהסוכן קורא מחשבשבת בזמן הריצה (hashFileGaps) */
export async function hashFilePreviewOf(sql: Sql, plantId: string, id: string): Promise<HashFilePreview> {
  const note = (
    await sql<{ id: string; doc_no: string; customer: string; status: string; hash_guard: string; hash_sent_at: string | null }>`
      select id, doc_no, customer, status, hash_guard, hash_sent_at::text as hash_sent_at from deliveries where plant_id = ${plantId} and id = ${id}
    `
  )[0];
  if (!note) throw new MesError("התעודה לא נמצאה");
  if (!["issued", "shipped"].includes(note.status)) throw new MesError(note.status === "cancelled" ? "התעודה מבוטלת" : "התעודה עוד לא הונפקה");
  // אותם תיקונים בדרך כמו בקליטה האוטומטית ובייצוא הידני (rules/hash-fit prepareNote, CTO 24.11): הקובץ כאן = הקובץ שנשלח
  const lines = await withBoiRate(prepareNote(await hashLinesFor(sql, plantId, id)).lines);
  if (!lines.length) throw new MesError("אין בתעודה שורות לחשבשבת");
  let file: { doc: string; prm: string };
  try {
    file = buildHashMove(lines, new Date().toISOString());
  } catch (error) {
    if (error instanceof PriceDoesNotFit) throw new MesError(error.message);
    throw error;
  }
  const card = (await sql<{ customer_no: string }>`select customer_no from customers where plant_id = ${plantId} and name = ${note.customer} limit 1`)[0];
  const fields = hashFileFields(file.doc, file.prm);
  return {
    id: note.id,
    docNo: note.doc_no,
    customer: note.customer,
    docType: isForeign(lines[0]!) ? EXPORT_DOC_TYPE : DOC_TYPE,
    length: Number(file.prm.split("\r\n")[0]),
    records: lines.length,
    doc: file.doc,
    prm: file.prm,
    fields,
    gaps: hashFileGaps(lines, card?.customer_no ?? ""),
    guard: note.hash_guard ?? "",
    sent: Boolean(note.hash_sent_at),
    docB64: b64(encode1255(file.doc)),
    prmB64: b64(encode1255(file.prm)),
  };
}

const idOf = (input: unknown) => ({ id: str(obj(input).id, 80) });

export const previewHashFile = createServerFn({ method: "POST" })
  .validator(idOf)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HashFilePreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.id) throw new MesError("לא נבחרה תעודה");
      return hashFilePreviewOf(await getSql(), member.plantId, data.id);
    });
  });

export const downloadHashFile = createServerFn({ method: "POST" })
  .validator(idOf)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HashFileDownload>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.id) throw new MesError("לא נבחרה תעודה");
      const sql = await getSql();
      const p = await hashFilePreviewOf(sql, member.plantId, data.id);
      const base = hashFileBase(p.docNo);
      const readme = hashFileReadme({ ...p, by: member.displayName, at: fmtDateTime(new Date()) });
      const files = [
        { name: `IMOVEIN-${base}.DOC`, bytes: encode1255(p.doc) },
        { name: `IMOVEIN-${base}.PRM`, bytes: encode1255(p.prm) },
        // README ב־UTF-8 עם BOM: נפתח נכון בפנקס הרשימות
        { name: "README.txt", bytes: new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(readme)]) },
      ];
      // רק שורה ביומן: hash_sent_at / hash_status / hash_batch / hash_guard לא נוגעים
      await logDeliveryEvent(member.plantId, p.id, "חשבשבת", `הורד קובץ לקליטה ידנית (לא סומנה נשלחה) — ${member.displayName}`, member.displayName, sql);
      return { name: `IMOVEIN-${base}.zip`, zip: b64(zipStore(files)), files: files.map((f) => f.name) };
    });
  });
