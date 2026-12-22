/**
 * Packing List (תעודת ייצוא) כ־PDF עם טקסט אמיתי ושדות לעריכה (הבעלים 17.12.2026: "ייצור ה PDF (לא להדפסה) יהיה PDF עם טקסט שניתן לעריכה").
 *
 * עד היום ה־PDF של תעודה (מייל ללקוח) היה צילום של הדף (page-raster → JPEG): אי אפשר לסמן, להעתיק, לחפש או לערוך. כאן הדף נבנה בשרת
 * עם pdf-lib, באותו סדר כמו ההדפסה (components/packing-list.tsx): ראש החברה, ORIGINAL / COPY, "Packing List No:", To / Ship To / פרטי המסמך,
 * טבלת Quantity · Item Key · Item Description, הסיכום (rules/packing-list packingSummary, כולל מה שסומן "לא להציג") והחתימות.
 *
 * כל ערך משתנה הוא שדה טופס (AcroForm) בגופן Helvetica, שכל קורא PDF חינמי יודע לערוך (Chrome, Edge, Acrobat Reader, טלפון): כתובת, משקל,
 * Inco Terms, תיאור, כמות, משטחים וכו׳. הכותרות, הלוגו והחתימות קבועים. ערך עם אותיות שאין ב־Helvetica (עברית) נכתב כטקסט רגיל בגופן Heebo:
 * נבחר ומועתק, אבל לא שדה. מה שנערך ב־PDF לא חוזר ל־GOLD FLOW ולא לחשבשבת: התעודה במערכת היא המקור.
 * ההדפסה לא משתנה: היא עדיין מה־HTML.
 */
import { PDFDocument, rgb, StandardFonts, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { DeliveryDoc } from "@/lib/mes/api/delivery";
import type { PlantDocProfile } from "@/lib/mes/rules/plant-profile";
import { docLine } from "@/lib/mes/rules/plant-profile";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { englishMarkLabel } from "@/lib/mes/rules/ship-to-edit";
import { packingLineViews, packingSummary } from "@/lib/mes/rules/packing-list";
import { fmtTime, israelYmd, toInstant } from "@/lib/mes/rules/dates";
import { visualRtl, wrapWords } from "@/lib/mes/rules/bidi-line";
import { qrRows } from "@/lib/mes/box-qr";
import { signUrl } from "@/lib/mes/rules/sign-code";
import { signedReceipt } from "@/lib/mes/rules/delivery-pack";

export type PackingMark = "מקור" | "העתק" | "טיוטה";

/** התמונות של הדף, כבר כבייטים (אין כאן רשת): הלוגו, חתימת החברה, וחתימת המקבל כשנחתמה */
export type PackingImages = { mark?: Uint8Array | null; companySignature?: Uint8Array | null; recipientSignature?: Uint8Array | null };

const A4: [number, number] = [595.28, 841.89];
const M = 36;
const MM = 72 / 25.4;
const HEBREW = /[\u0590-\u05FF\uFB1D-\uFB4F\u20AA]/;
const BLACK = rgb(0, 0, 0);

type Fonts = { helv: PDFFont; helvBold: PDFFont; helvBoldItalic: PDFFont; helvItalic: PDFFont; he: PDFFont; heBold: PDFFont; la: PDFFont };

const enNum = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });

/** 11/10/2026 */
function enDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ymd;
}

/** Helvetica (WinAnsi) יודע לכתוב את הטקסט? אחרת — טקסט רגיל בגופן Heebo, לא שדה */
function helvCan(font: PDFFont, text: string): boolean {
  try {
    font.encodeText(text);
    return true;
  } catch {
    return false;
  }
}

/** רוחב שורה בגופן הנכון לכל תו (Helvetica כשאפשר, Heebo לעברית / מה שאין ב־WinAnsi) */
function pieces(text: string, bold: boolean, f: Fonts): { text: string; font: PDFFont }[] {
  const out: { text: string; font: PDFFont }[] = [];
  for (const ch of text) {
    const font = HEBREW.test(ch) ? (bold ? f.heBold : f.he) : helvCan(bold ? f.helvBold : f.helv, ch) ? (bold ? f.helvBold : f.helv) : f.la;
    const last = out.at(-1);
    if (last && last.font === font) last.text += ch;
    else out.push({ text: ch, font });
  }
  return out;
}
const widthOf = (text: string, size: number, bold: boolean, f: Fonts) => pieces(text, bold, f).reduce((w, p) => w + p.font.widthOfTextAtSize(p.text, size), 0);

/** שורה משמאל לימין; עברית בתוכה בסדר חזותי (כמו הזמנת הרכש) */
function drawLine(page: PDFPage, text: string, x: number, y: number, size: number, bold: boolean, f: Fonts) {
  const visual = HEBREW.test(text) ? visualRtl(text) : text;
  let at = x;
  for (const p of pieces(visual, bold, f)) {
    const t = p.font === f.he || p.font === f.heBold ? [...p.text].reverse().join("") : p.text;
    page.drawText(t, { x: at, y, size, font: p.font, color: BLACK });
    at += p.font.widthOfTextAtSize(p.text, size);
  }
}

/** שורות אחרי שבירה לרוחב, כל שורה שהוקלדה נשמרת כשורה */
function wrap(text: string, width: number, size: number, bold: boolean, f: Fonts): string[] {
  return text
    .split("\n")
    .flatMap((line) => (line.trim() ? wrapWords(line, width, (s) => widthOf(s, size, bold, f)) : []));
}

async function embedImage(doc: PDFDocument, bytes: Uint8Array | null | undefined): Promise<PDFImage | null> {
  if (!bytes || bytes.length < 8) return null;
  try {
    // PNG מתחיל ב־\x89PNG, JPEG ב־FF D8
    return bytes[0] === 0x89 && bytes[1] === 0x50 ? await doc.embedPng(bytes) : bytes[0] === 0xff && bytes[1] === 0xd8 ? await doc.embedJpg(bytes) : null;
  } catch {
    return null;
  }
}

/** בונה את ה־PDF. נבדק ב־_test/db/packing-pdf.test.ts: טקסט אמיתי, שדות לעריכה, ומה שהוסתר בטיוטה לא מופיע */
export async function packingPdf(doc: DeliveryDoc, mark: PackingMark, profile: PlantDocProfile, images: PackingImages = {}): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const { HEEBO_PDF } = await import("@/lib/mes/fonts/heebo-pdf.server");
  const embed = (b64: string) => pdf.embedFont(Buffer.from(b64, "base64"), { subset: true });
  const f: Fonts = {
    helv: await pdf.embedFont(StandardFonts.Helvetica),
    helvBold: await pdf.embedFont(StandardFonts.HelveticaBold),
    helvItalic: await pdf.embedFont(StandardFonts.HelveticaOblique),
    helvBoldItalic: await pdf.embedFont(StandardFonts.HelveticaBoldOblique),
    he: await embed(HEEBO_PDF.hebrewRegular),
    heBold: await embed(HEEBO_PDF.hebrewBold),
    la: await embed(HEEBO_PDF.latinRegular),
  };
  const title = `Packing List ${docLabel(doc.docNo)}`;
  pdf.setTitle(title);
  pdf.setSubject(profile.nameEn || "Packing List");
  pdf.setCreator("GOLD FLOW");
  pdf.setProducer("GOLD FLOW");
  const form = pdf.getForm();
  const [W, H] = A4;
  const left = M;
  const right = W - M;
  const contentW = right - left;
  let page = pdf.addPage(A4);
  const used = new Set<string>();
  const fieldName = (base: string) => {
    const clean = base.replace(/[^A-Za-z0-9_]/g, "_");
    let name = clean;
    for (let n = 2; used.has(name); n++) name = `${clean}_${n}`;
    used.add(name);
    return name;
  };

  /**
   * ערך לעריכה: שדה טקסט שקוף בלי מסגרת, בגובה השורות שלו. מחזיר את הגובה שתפס. ערך שאין לו Helvetica (עברית) — טקסט רגיל.
   * ערך ריק — שדה ריק (אפשר למלא), עם "—" רק בהדפסה של הסיכום
   */
  function value(name: string, text: string, x: number, top: number, width: number, size: number, opts: { bold?: boolean; minLines?: number } = {}): number {
    const bold = Boolean(opts.bold);
    const lines = wrap(text, width - 4, size, bold, f);
    const rows = Math.max(opts.minLines ?? 1, lines.length || 1);
    const lead = size * 1.25;
    const height = rows * lead + 2;
    const font = bold ? f.helvBold : f.helv;
    if (!helvCan(font, text.replace(/\n/g, ""))) {
      lines.forEach((line, i) => drawLine(page, line, x + 2, top - size - i * lead, size, bold, f));
      return height;
    }
    const field = form.createTextField(fieldName(name));
    if (rows > 1 || text.includes("\n")) field.enableMultiline();
    field.setText(rows > 1 ? lines.join("\n") : text);
    field.addToPage(page, { x, y: top - height, width, height, font, borderWidth: 0, borderColor: undefined, backgroundColor: undefined, textColor: BLACK });
    field.setFontSize(size);
    return height;
  }

  // ראש הדף: הלוגו משמאל, שם החברה באנגלית מימין, קו שחור (כמו ב־HTML: 13 מ״מ, 0.6 מ״מ)
  let y = H - M;
  const logo = await embedImage(pdf, images.mark);
  const logoH = 13 * MM;
  if (logo) page.drawImage(logo, { x: left, y: y - logoH, width: (logo.width / logo.height) * logoH, height: logoH });
  if (profile.nameEn) {
    const w = f.helvBoldItalic.widthOfTextAtSize(profile.nameEn, 16);
    page.drawText(profile.nameEn, { x: right - w, y: y - logoH + 2, size: 16, font: f.helvBoldItalic, color: BLACK });
  }
  y -= logoH + 2 * MM;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 0.6 * MM, color: BLACK });
  y -= 1.5 * MM;
  for (const line of [profile.addressEn, docLine(profile, "packing.contact")].filter(Boolean)) {
    const w = widthOf(line, 7.5, false, f);
    y -= 9;
    drawLine(page, line, left + (contentW - w) / 2, y, 7.5, false, f);
  }
  if (profile.taxId) {
    y -= 14;
    drawLine(page, `B.N. ${profile.taxId}`, left, y, 8.5, false, f);
  }

  // ORIGINAL / COPY מימין, ואז הכותרת במרכז
  const cancelled = doc.status === "cancelled";
  const markText = cancelled ? `CANCELLED · ${mark === "מקור" ? "ORIGINAL" : mark === "טיוטה" ? "DRAFT" : "COPY"}` : englishMarkLabel(mark, Boolean(doc.reissued));
  y -= 20;
  const markW = widthOf(markText, 12, true, f);
  drawLine(page, markText, right - markW, y, 12, true, f);
  y -= 26;
  const head = "Packing List ";
  const no = "No: ";
  const label = docLabel(doc.docNo);
  const headW = f.helvBold.widthOfTextAtSize(head, 19) + f.helvBold.widthOfTextAtSize(no, 16) + f.helvBold.widthOfTextAtSize(label, 19) + 6;
  let hx = left + (contentW - headW) / 2;
  page.drawText(head, { x: hx, y, size: 19, font: f.helvBold, color: BLACK });
  hx += f.helvBold.widthOfTextAtSize(head, 19);
  page.drawText(no, { x: hx, y, size: 16, font: f.helvBold, color: BLACK });
  hx += f.helvBold.widthOfTextAtSize(no, 16) + 6;
  page.drawText(label, { x: hx, y, size: 19, font: f.helvBold, color: BLACK });
  if (cancelled) {
    y -= 18;
    drawLine(page, `This packing list was cancelled${doc.cancelledAt ? ` on ${enDate(doc.cancelledAt.slice(0, 10))}` : ""}. Not valid.`, left, y, 9, true, f);
  }

  // שלוש עמודות: To · Ship To · פרטי המסמך
  y -= 7 * MM;
  const size = 9.5;
  const gap = 5 * MM;
  const colW = (contentW - 2 * gap) / 2.9;
  const xTo = left;
  const xShip = left + colW + gap;
  const xFacts = left + 2 * (colW + gap);
  const factsW = right - xFacts;
  const first = doc.lines[0];
  const spec = first?.spec;
  const shipTo = [...(doc.shipAddress ?? "").split("\n"), doc.reissued ? "" : (spec?.shipToCity ?? "")].map((part) => part.trim()).filter(Boolean);
  const contact = doc.contact || spec?.shipToContact || "";
  const distinct = (values: string[]) => [...new Set(values.filter(Boolean))].join(", ");
  const created = toInstant(doc.createdAt);
  const facts: [string, string][] = [
    ["Date", enDate(doc.docDate)],
    ["Hour", created && israelYmd(created) === doc.docDate ? fmtTime(doc.createdAt) : ""],
    ["Cust. Order #", distinct(doc.lines.map((line) => line.orderNo)) || spec?.poRef || ""],
    ["Work Order", distinct(doc.lines.map((line) => line.jobNo))],
    ["Customer ID", doc.customerNo || ""],
    ["Inco Terms", doc.incoterms],
    ["HS #", doc.hsCode],
    ...(doc.originCountry ? ([["Country of Origin", doc.originCountry]] as [string, string][]) : []),
  ];

  drawLine(page, "To:", xTo, y - size, size, true, f);
  drawLine(page, "Ship To :", xShip, y - size, size, true, f);
  const lead = size * 1.25;
  const toText = [doc.customer, doc.billAddress, doc.billCity, doc.billPhone ? `Tel: ${doc.billPhone}` : ""].filter(Boolean).join("\n");
  const shipText = [...shipTo, contact ? `Att: ${contact}` : "", doc.phone && doc.phone !== doc.billPhone ? `Tel: ${doc.phone}` : "", doc.shipInfo].filter(Boolean).join("\n");
  const toH = value("to", toText, xTo - 2, y - lead - 2, colW, size, { minLines: 3 });
  const shipH = value("ship_to", shipText, xShip - 2, y - lead - 2, colW, size, { minLines: 3 });
  const labelW = Math.max(...facts.map(([l]) => f.helv.widthOfTextAtSize(`${l} :`, size)));
  let fy = y;
  for (const [key, val] of facts) {
    const lw = f.helv.widthOfTextAtSize(`${key} :`, size);
    page.drawText(`${key} :`, { x: xFacts + labelW - lw, y: fy - size, size, font: f.helv, color: BLACK });
    const h = value(`fact_${key}`, val, xFacts + labelW + 2 * MM - 2, fy + 1, factsW - labelW - 2 * MM + 2, size);
    fy -= Math.max(lead + 1.7, h);
  }
  y = Math.min(y - lead - 2 - toH, y - lead - 2 - shipH, fy) - 5 * MM;

  // הטבלה
  const qtyW = 23 * MM;
  const keyW = 42 * MM;
  const descX = left + qtyW + keyW;
  const descW = right - descX;
  const header = (top: number) => {
    page.drawText("Quantity", { x: left, y: top - size - 1.5 * MM, size, font: f.helvBold, color: BLACK });
    page.drawText("Item Key", { x: left + qtyW, y: top - size - 1.5 * MM, size, font: f.helvBold, color: BLACK });
    page.drawText("Item Description", { x: descX, y: top - size - 1.5 * MM, size, font: f.helvBold, color: BLACK });
    const under = top - size - 3 * MM;
    page.drawLine({ start: { x: left, y: under }, end: { x: right, y: under }, thickness: 0.5 * MM, color: BLACK });
    return under;
  };
  y = header(y);
  const views = packingLineViews(doc.lines, doc.perCarton);
  const bottomReserve = 50 * MM;
  doc.lines.forEach((line, index) => {
    const { pallets, rows, counts, before } = views[index]!;
    const desc = [`${line.description}${line.details ? ` - ${line.details}` : ""}`, ...rows, pallets, counts, before].filter(Boolean).join("\n");
    const descLines = wrap(desc, descW - 4, size, false, f).length || 1;
    const need = descLines * lead + 2 + 1.5 * MM;
    if (y - need < M + bottomReserve) {
      page = pdf.addPage(A4);
      y = header(H - M);
    }
    const top = y - 1.5 * MM + 2;
    value(`qty_${index + 1}`, enNum(line.qty), left - 2, top, qtyW - 2, size);
    value(`item_${index + 1}`, line.itemCode, left + qtyW - 2, top, keyW - 2, size);
    const h = value(`desc_${index + 1}`, desc, descX - 2, top, descW + 2, size, { minLines: descLines });
    y = top - h;
  });
  y -= 1.5 * MM;
  page.drawLine({ start: { x: left, y }, end: { x: right, y }, thickness: 0.5 * MM, color: BLACK });

  // הסיכום: מה שסומן "לא להציג" בטיוטה (note_hide) לא נכתב
  y -= 4 * MM;
  const summary = packingSummary({ lines: doc.lines, cartons: doc.cartons, perCarton: doc.perCarton, pallets: doc.pallets, weightKg: doc.weightKg, hide: doc.noteHide });
  const sumLabelW = Math.max(0, ...summary.map(([l]) => f.helv.widthOfTextAtSize(l, size)));
  for (const [key, val] of summary) {
    page.drawText(key, { x: left, y: y - size, size, font: f.helv, color: BLACK });
    value(`sum_${key}`, val, left + sumLabelW + 3 * MM - 2, y + 1, 30 * MM, size);
    y -= lead + 1.5 * MM;
  }

  // החתימות בתחתית הדף האחרון: QR לחתימה (כשיש קוד), קו המקבל, קו החברה עם החתימה ושם החברה
  const baseY = M + 6 * MM;
  const qrCode = cancelled ? "" : doc.signCode;
  if (qrCode) {
    const rowsQr = qrRows(signUrl(qrCode));
    const side = 26 * MM;
    const cell = side / rowsQr.length;
    const qx = left;
    const qy = baseY;
    drawLine(page, "Scan to sign", qx + (side - widthOf("Scan to sign", 7.5, true, f)) / 2, qy + side + 3, 7.5, true, f);
    rowsQr.forEach((row, ry) => {
      [...row].forEach((on, rx) => {
        if (on === "1") page.drawRectangle({ x: qx + rx * cell, y: qy + side - (ry + 1) * cell, width: cell, height: cell, color: BLACK });
      });
    });
    drawLine(page, qrCode, qx + (side - widthOf(qrCode, 7, false, f)) / 2, qy - 9, 7, false, f);
  }
  const lineY = baseY + 16 * MM;
  const recW = 55 * MM;
  const recX = left + (contentW - recW) / 2 + 10 * MM;
  page.drawLine({ start: { x: recX, y: lineY }, end: { x: recX + recW, y: lineY }, thickness: 0.25 * MM, color: BLACK });
  const signed = signedReceipt(doc);
  const recSig = await embedImage(pdf, images.recipientSignature);
  if (signed && recSig) {
    const h = 12 * MM;
    const w = Math.min(recW, (recSig.width / recSig.height) * h);
    page.drawImage(recSig, { x: recX + (recW - w) / 2, y: lineY + 1, width: w, height: h });
  }
  const recLabel = "Signature of Recipient";
  page.drawText(recLabel, { x: recX + (recW - f.helvBold.widthOfTextAtSize(recLabel, 10)) / 2, y: lineY - 13, size: 10, font: f.helvBold, color: BLACK });
  if (signed) {
    const who = `${signed.name} · ${signed.at}`;
    drawLine(page, who, recX + (recW - widthOf(who, 8.5, false, f)) / 2, lineY - 25, 8.5, false, f);
  }
  const coW = 60 * MM;
  const coX = right - coW;
  page.drawLine({ start: { x: coX, y: lineY }, end: { x: right, y: lineY }, thickness: 0.25 * MM, color: BLACK });
  const coSig = await embedImage(pdf, images.companySignature);
  if (coSig) {
    const h = 12 * MM;
    const w = Math.min(coW, (coSig.width / coSig.height) * h);
    page.drawImage(coSig, { x: coX + (coW - w) / 2, y: lineY + 1, width: w, height: h });
  }
  if (profile.nameEn) {
    const w = f.helvBoldItalic.widthOfTextAtSize(profile.nameEn, 10);
    page.drawText(profile.nameEn, { x: coX + (coW - Math.min(w, coW)) / 2, y: lineY - 13, size: 10, font: f.helvBoldItalic, color: BLACK });
  }

  form.updateFieldAppearances(f.helv);
  return pdf.save();
}

/** תמונה מהפרופיל / החתימה → בייטים: data URL, כתובת מלאה, או נתיב באתר (/brand/…) מול כתובת האתר. כישלון = בלי התמונה, לא כישלון של הדף */
export async function imageBytes(ref: string, origin: string): Promise<Uint8Array | null> {
  const src = String(ref ?? "").trim();
  if (!src) return null;
  const data = /^data:image\/[a-z+]+;base64,(.+)$/i.exec(src);
  if (data) return new Uint8Array(Buffer.from(data[1]!, "base64"));
  const url = /^https?:\/\//i.test(src) ? src : src.startsWith("/") ? `${origin}${src}` : "";
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}
