/**
 * מספר המבלט שעל חותמת הגרפיקה / הפריסה, כשהוא לא בשכבת הטקסט של הקובץ (18.11.2026, פריט b2a3a2fa: קובץ הגרפיקה של לקוח ב,
 * "משה יוסף 162331"). קודם שכבת הטקסט (thread-jobs.server.ts attachmentNumbers); כשהמספר מצויר כצורה ולא כטקסט — קריאה מהתמונה.
 *
 * קריאה אחת לכל מייל, רק כשאין מספר הזמנה, אין התאמה לפי הטקסט ויש קובץ גרפיקה. מה שחוזר הוא טקסט לא אמין: רק מספרים בצורת מבלט
 * (עד 4 אותיות ו־5–6 ספרות), והם משמשים רק להשוואה מול מבלטים של פקעות קיימות של אותו לקוח. כשל = אין מספר, והקליטה ממשיכה.
 */
import { aiFetch, aiKeyPresent } from "@/lib/mes/ai/client";
import { signatureImage } from "@/lib/mes/mail/same-mail";

export type StampFile = { name: string; mime: string; size: number; content: Buffer };

const PROMPT =
  "This is packaging artwork or a die-line (dieline) drawing from a printing plant. Find the die number on it: a 5-6 digit number, " +
  "sometimes with a prefix (MY, DOT, Dot, DGLW, DGLX), usually in a stamp or title block next to a person's name, the word מבלט / פריסה / DIE / DOT, " +
  "or the dieline dimensions. Do not return dimensions, dates, phone numbers or barcodes. " +
  'Reply JSON only: {"numbers": ["162331"]} — every candidate die number exactly as printed, or {"numbers": []} when there is none.';

type Fetcher = typeof fetch;
let fetcher: Fetcher | null = null;
/** לבדיקות: החלפת הקריאה ל־AI */
export function setStampFetcher(fn: Fetcher | null) {
  fetcher = fn;
}

/** מספר בצורת מבלט: עד 4 אותיות לועזיות, 5–6 ספרות, ואולי אות אחת בסוף */
export function dieShaped(value: unknown): string {
  const s = String(value ?? "").replace(/[\s.:#-]/g, "");
  return /^[A-Za-z]{0,4}\d{5,6}[A-Za-z]?$/.test(s) ? s : "";
}

/**
 * העמוד הראשון של PDF כתמונה (PNG). קובץ גרפיקה הוא וקטורי: אין בו תמונת עמוד מוטמעת כמו בסריקה, וטקסט שהומר לצורות אינו בשכבת
 * הטקסט — לכן מציירים את העמוד (pdf.js דרך unpdf, עם @napi-rs/canvas שמגיע עם pdfjs-dist). לא הצליח — null.
 */
export async function pdfPageImage(bytes: Buffer): Promise<Buffer | null> {
  try {
    const { renderPageAsImage } = await import("unpdf");
    const png = await renderPageAsImage(new Uint8Array(bytes), 1, { canvasImport: () => import("@napi-rs/canvas"), scale: 2 });
    return png.byteLength > 1000 ? Buffer.from(png) : null;
  } catch {
    return null;
  }
}

/** המספרים שעל חותמת הגרפיקה, מהתמונה של הקובץ. [] — אין קובץ מתאים, אין מפתח, או שהקריאה נכשלה */
export async function readStampNumbers(files: StampFile[]): Promise<string[]> {
  if (!aiKeyPresent()) return [];
  const art = files.filter((f) => !signatureImage(f) && f.size < 8_000_000 && (/pdf|image\/(jpeg|png|webp)/i.test(f.mime) || /\.(pdf|jpe?g|png|webp)$/i.test(f.name))).slice(0, 2);
  if (!art.length) return [];
  const { defaultScanModel, orderContent } = await import("@/lib/mes/scan-read");
  const images: Array<Record<string, unknown>> = [];
  for (const f of art) {
    // העמוד הראשון של כל קובץ: החותמת נמצאת בו. PDF — העמוד מצויר לתמונה; אם לא הצליח, תמונת העמוד המוטמעת (סריקה)
    const isPdf = /pdf/i.test(f.mime) || /\.pdf$/i.test(f.name);
    const page = isPdf ? await pdfPageImage(f.content) : null;
    if (page) {
      images.push({ type: "image_url", image_url: { url: `data:image/png;base64,${page.toString("base64")}`, detail: "high" } });
      continue;
    }
    try {
      images.push(...(await orderContent(f.content, f.mime, f.name)).slice(0, 1));
    } catch {
      // קובץ בלי תמונה לקריאה
    }
  }
  if (!images.length) return [];
  try {
    const response = await aiFetch(
      { model: defaultScanModel(), temperature: 0, max_tokens: 200, response_format: { type: "json_object" }, messages: [{ role: "user", content: [{ type: "text", text: PROMPT }, ...images] }] },
      { signal: AbortSignal.timeout(40_000), ...(fetcher ? { fetcher } : {}) },
    );
    if (!response.ok) return [];
    const body = (await response.json()) as { choices?: { message?: { content?: string } }[] };
    const text = body.choices?.[0]?.message?.content ?? "";
    const raw = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as { numbers?: unknown };
    const list = Array.isArray(raw.numbers) ? raw.numbers : [];
    return [...new Set(list.map(dieShaped).filter(Boolean))].slice(0, 6);
  } catch {
    return [];
  }
}
