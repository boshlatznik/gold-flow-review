/**
 * קריאת הטקסט של ה־PDF לדירוג (file-rank.ts): טקסט בלבד, בלי AI. סרוק / שגיאה — "".
 * מייל עם PDF אחד לא נדרש: אין מה לדרג.
 */
import { rankPdfs, type PdfRank } from "@/lib/mes/mail/file-rank";

export async function pdfTextOf(content: Buffer): Promise<string> {
  try {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const got = await extractText(await getDocumentProxy(new Uint8Array(content)), { mergePages: true });
    return Array.isArray(got.text) ? got.text.join("\n") : String(got.text ?? "");
  } catch {
    return "";
  }
}

export async function rankPdfFiles<T extends { name: string; content: Buffer }>(pdfs: T[]): Promise<PdfRank<T>> {
  if (pdfs.length < 2) return { read: pdfs, skipped: [], signals: [] };
  const texts: string[] = [];
  for (const f of pdfs) texts.push(await pdfTextOf(f.content));
  return rankPdfs(pdfs, texts);
}
