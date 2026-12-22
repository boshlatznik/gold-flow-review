/**
 * הקריאה המהירה מקובץ הזמנה, בלי תלות ב־order-read.server וב־ai/compare.server: שניהם משתמשים בה, והיא לא משתמשת באף אחד מהם
 * (שבירת מעגל, audit 2026-12 PR-10).
 */
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { readOrderLayout } from "@/lib/mes/po-layout";
import { pdfScanImages } from "@/lib/mes/pdf-images";

/**
 * קריאה מהירה מהקובץ עצמו: PDF עם שכבת טקסט (לפי מיקום, אחרת הפענוח הרגיל).
 * weak = הקריאה לא הצליחה — אין שורות הזמנה (גם אם "נמצא" לקוח: בסריקה שכבת הטקסט של הסורק שבורה, מילים מודבקות).
 * scanned = יש בקובץ תמונת עמוד: ה־AI קורא מהתמונה, לא משכבת הטקסט של הסורק.
 */
export const isPdfFile = (mime: string, name: string) => mime.includes("pdf") || name.toLowerCase().endsWith(".pdf");

/** the PDF's text layer, as quickPull reads it ("" — no text) */
export async function pdfBody(bytes: Buffer): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(new Uint8Array(bytes));
  const extracted = await extractText(pdf, { mergePages: true });
  return Array.isArray(extracted.text) ? extracted.text.join("\n") : String(extracted.text ?? "");
}

export async function quickPull(bytes: Buffer, mime: string, name: string, known?: { body: string }): Promise<{ pulled: PulledOrder; body: string; weak: boolean; isPdf: boolean; isImage: boolean; scanned: boolean }> {
  const isPdf = isPdfFile(mime, name);
  const isImage = /jpeg|jpg|png|webp/.test(mime) || /\.(jpe?g|png|webp)$/i.test(name);
  let body = "";
  if (isPdf) body = known ? known.body : await pdfBody(bytes);
  // קודם לפי מיקום הטקסט בעמוד (פורמט מוכר, למשל custr); אחרת הקריאה הרגילה
  const pulled = (isPdf ? await readOrderLayout(new Uint8Array(bytes)) : null) ?? pullPurchaseOrder(body);
  const weak = !pulled.foreign && pulled.lines.length === 0;
  const scanned = isPdf && weak && (await pdfScanImages(new Uint8Array(bytes)).catch(() => [] as Buffer[])).length > 0;
  return { pulled, body, weak, isPdf, isImage, scanned };
}
