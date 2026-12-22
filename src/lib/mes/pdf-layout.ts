/**
 * פריטי הטקסט של PDF עם המיקום שלהם — משכבת הטקסט, לא מקריאה אופטית.
 *
 * אחריות: לכל מחרוזת בעמוד — הטקסט, x/y (מלמעלה, בנקודות) והרוחב. כך אפשר לשייך מחרוזת לעמודה או לבלוק לפי המיקום.
 * לא עושה: לא מרנדר תמונה, לא מפענח הזמנה (po-layout.ts) ולא קורא טקסט מתמונות.
 */

export type TextItem = { page: number; x: number; y: number; w: number; s: string };

export async function pdfTextItems(bytes: Uint8Array): Promise<TextItem[]> {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(bytes);
  const out: TextItem[] = [];
  for (let page = 1; page <= pdf.numPages; page++) {
    const p = await pdf.getPage(page);
    const height = p.getViewport({ scale: 1 }).height;
    const content = await p.getTextContent();
    for (const raw of content.items as { str?: string; transform?: number[]; width?: number }[]) {
      const s = (raw.str ?? "").replace(/\s+/g, " ").trim();
      if (!s || !raw.transform) continue;
      out.push({ page, x: raw.transform[4] ?? 0, y: height - (raw.transform[5] ?? 0), w: raw.width ?? 0, s });
    }
  }
  return out.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
}
