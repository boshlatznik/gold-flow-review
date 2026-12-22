/**
 * קריאת קובץ התעודות החתומות בדפדפן (rules/signed-import.ts): כל עמוד מצויר (pdf.js), ה־QR מפוענח מהתמונה (BarcodeDetector,
 * אותו גלאי של הסריקה במצלמה), שכבת הטקסט נקראת, ונשמרת תמונה קטנה למסך הבדיקה. בלי OCR ובלי שרת: הקובץ לא עולה כולו.
 * בקליטה כל תעודה נחתכת לקובץ PDF משלה (pdf-lib) עם העמודים שלה, ונשלחת ל־receiveSignedNote הקיים.
 * נטען רק כשפותחים את החלון (import דינמי), כך שהספריות לא נכנסות למסך התעודות עצמו.
 */
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import { PDFDocument } from "pdf-lib";
import { prepareZXingModule } from "barcode-detector/ponyfill";
import zxingWasm from "zxing-wasm/reader/zxing_reader.wasm?url";
import { makeDetector, type Detector } from "@/components/scan-dialog";
import { MAX_IMPORT_PAGES, type PageRead } from "@/lib/mes/rules/signed-import";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
// מפענח ה־QR (כשאין BarcodeDetector בדפדפן, כמו ב־Chrome של Windows) נטען מהאתר עצמו ולא מ־CDN חיצוני
prepareZXingModule({ overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? zxingWasm : prefix + path) } });

export type ReadPage = PageRead & { thumb: string };

/** A4 ב־~190 DPI: QR של 26 מ״מ יוצא כ־190 פיקסלים, מספיק לגלאי */
const SCALE = 2.6;
const THUMB_W = 180;

type CanvasSource = Parameters<Detector["detect"]>[0];

async function qrOf(detector: Detector, canvas: HTMLCanvasElement): Promise<string[]> {
  const found = await detector.detect(canvas as unknown as CanvasSource).catch(() => []);
  const qr = found.map((f) => f.rawValue).filter(Boolean);
  if (qr.length) return qr;
  // ה־QR יושב בתחתית העמוד: ניסיון שני על השליש התחתון, מוגדל פי 2
  const part = document.createElement("canvas");
  const h = Math.round(canvas.height / 3);
  part.width = canvas.width * 2;
  part.height = h * 2;
  const ctx = part.getContext("2d");
  if (!ctx) return [];
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(canvas, 0, canvas.height - h, canvas.width, h, 0, 0, part.width, part.height);
  const again = await detector.detect(part as unknown as CanvasSource).catch(() => []);
  return again.map((f) => f.rawValue).filter(Boolean);
}

function thumbOf(canvas: HTMLCanvasElement): string {
  const t = document.createElement("canvas");
  t.width = THUMB_W;
  t.height = Math.round((canvas.height / canvas.width) * THUMB_W);
  const ctx = t.getContext("2d");
  if (!ctx) return "";
  ctx.drawImage(canvas, 0, 0, t.width, t.height);
  return t.toDataURL("image/jpeg", 0.7);
}

/** כל העמודים: QR, טקסט ותמונה קטנה. onPage מדווח התקדמות */
export async function readSignedPdf(bytes: ArrayBuffer, onPage?: (done: number, total: number) => void): Promise<ReadPage[]> {
  const doc = await pdfjs.getDocument({ data: new Uint8Array(bytes.slice(0)) }).promise;
  if (doc.numPages > MAX_IMPORT_PAGES) throw new Error(`too-many:${doc.numPages}`);
  const detector = await makeDetector();
  const pages: ReadPage[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const viewport = page.getViewport({ scale: SCALE });
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;
    const content = await page.getTextContent().catch(() => ({ items: [] as unknown[] }));
    const text = (content.items as { str?: string }[]).map((i) => i.str ?? "").join(" ");
    pages.push({ qr: await qrOf(detector, canvas), text, thumb: thumbOf(canvas) });
    page.cleanup();
    onPage?.(n, doc.numPages);
  }
  await doc.cleanup();
  return pages;
}

/** הקובץ המקורי, נטען פעם אחת לכל החיתוכים */
export function loadSource(bytes: ArrayBuffer): Promise<PDFDocument> {
  return PDFDocument.load(bytes, { ignoreEncryption: true });
}

/** קובץ PDF חדש עם העמודים האלה בלבד (מספרים מ־1), כ־base64 — מה ש־receiveSignedNote מקבל */
export async function pagesPdf(src: PDFDocument, pages: number[]): Promise<string> {
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, pages.map((p) => p - 1));
  for (const p of copied) out.addPage(p);
  const data = await out.save();
  let bin = "";
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000));
  return btoa(bin);
}
