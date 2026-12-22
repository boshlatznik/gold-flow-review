// קובץ PDF של תעודות חתומות, נבנה בזמן הבדיקה (בלי קובץ לקוח): כל עמוד A4, עם QR בתחתית בגודל של התעודה (26 מ״מ)
// כשיש קוד, ושורת טקסט כשיש. משמש את בדיקת המסד (_test/db/signed-import.test.ts) ואת בדיקת הדפדפן (_test/e2e/signed-import.test.mjs).
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import QRCode from "qrcode";

const MM = 72 / 25.4;

/** pages: [{ qr?: string, text?: string }] → Uint8Array */
export async function buildSignedPdf(pages) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (const p of pages) {
    const page = doc.addPage([210 * MM, 297 * MM]);
    page.drawText("Delivery note (signed copy)", { x: 20 * MM, y: 270 * MM, size: 18, font, color: rgb(0, 0, 0) });
    if (p.text) page.drawText(p.text, { x: 20 * MM, y: 255 * MM, size: 14, font, color: rgb(0, 0, 0) });
    page.drawText("Signature: ____________", { x: 120 * MM, y: 40 * MM, size: 12, font });
    if (p.qr) {
      const png = await QRCode.toBuffer(p.qr, { errorCorrectionLevel: "M", margin: 4, width: 400 });
      const img = await doc.embedPng(png);
      page.drawImage(img, { x: 12 * MM, y: 12 * MM, width: 26 * MM, height: 26 * MM });
    }
  }
  return doc.save();
}
