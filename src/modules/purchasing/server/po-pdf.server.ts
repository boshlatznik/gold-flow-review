/**
 * מודול הרכש, חלק 4: הזמנת הרכש כקובץ PDF — לספק במייל ולהדפסה. דף A4, עברית מימין לשמאל.
 * התבנית של תעודת המשלוח והצעת המחיר (CTO + הבעלים 29.11, 26/R00002): הלוגו וקו הזהב בראש, כותרת עם מספר בתיבה, כרטיס "לכבוד" כמו כרטיס הלקוח,
 * טבלה עם המטבע בתוך התאים, ת. אספקה רק כשיש, סכומים מתחת לעמודת הסה״כ (לפני מע״מ, מע״מ 18%, סה״כ לתשלום), הדחיפות כתג קטן,
 * בקשת האישור בתיבת הערות שקטה, וחתימה של מי שאישר (בעלים 3.11: "כל משתמש בחתימתו"). ה־PDF נבנה בשרת (נשלח במייל בלי דפדפן),
 * ולכן מצייר את אותה תבנית ולא את רכיבי ה־React עצמם.
 * ראש המסמך מהגדרות הרכש של המפעל (המודול נמכר בנפרד — בלי פרטי חברה קבועים בקוד). תאריך תשלום לא מודפס: אין לו עדיין מקור אמין.
 */
import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { HEEBO_PDF } from "@/lib/mes/fonts/heebo-pdf.server";
import { visualRtl, wrapWords } from "@/lib/mes/rules/bidi-line";
import { fmtDate } from "@/lib/mes/rules/dates";
import { LETTER_MARK_JPG } from "@/modules/purchasing/server/brand-mark.server";
import { poDoc, VAT_RATE } from "@/modules/purchasing/rules/po-doc";

const VAT_LABEL = "vat";

export type PoPdfInput = {
  letterhead: string[];
  numberText: string;
  docDate: string;
  supplierName: string;
  supplierKey: string;
  lines: { itemKey: string; itemName: string; details: string; qty: number; unit: string; price: number; currency: string; due: string | null }[];
  note: string;
  confirmText: string;
  /** רמת הדחיפות (בעלים 22.11): מודפסת מתחת לספק, ובדחוף באדום */
  urgency?: "regular" | "urgent";
  /** מע״מ המפעל (plants.vat_rate). חסר — 0.18, אות הזהב */
  vatRate?: number;
  signer: { name: string; image: string };
};

const A4: [number, number] = [595.28, 841.89];
const M = 36;
// ₪ קיים רק בגופן העברי (Heebo latin בלי U+20AA)
const HEBREW = /[֐-׿יִ-ﭏ₪]/;
type Fonts = { he: PDFFont; heBold: PDFFont; la: PDFFont; laBold: PDFFont };

function pieces(text: string, bold: boolean, f: Fonts): { text: string; font: PDFFont }[] {
  const out: { text: string; font: PDFFont }[] = [];
  for (const ch of text) {
    const font = HEBREW.test(ch) ? (bold ? f.heBold : f.he) : bold ? f.laBold : f.la;
    const last = out.at(-1);
    if (last && last.font === font) last.text += ch;
    else out.push({ text: ch, font });
  }
  return out;
}
const widthOf = (text: string, size: number, bold: boolean, f: Fonts) => pieces(text, bold, f).reduce((w, p) => w + p.font.widthOfTextAtSize(p.text, size), 0);

const SEP = " · ";

/**
 * שורה מיושרת לימין. שורה עם " · " נכתבת קטע אחרי קטע מימין לשמאל: בלי זה, מספרים וכתובות מקטעים שכנים מתחלפים מקום
 * (טל׳ / פקס / מייל בראש המסמך, "18%:" בשורת המע"מ — נראה בדוגמה 16.11)
 */
function drawRight(page: PDFPage, text: string, right: number, y: number, size: number, bold: boolean, f: Fonts, color = rgb(0, 0, 0)) {
  if (text.includes(SEP)) {
    let x = right;
    const parts = text.split(SEP);
    parts.forEach((part, i) => {
      drawRun(page, part, x, y, size, bold, f, color);
      x -= widthOf(visualRtl(part), size, bold, f);
      if (i < parts.length - 1) {
        drawRun(page, SEP, x, y, size, bold, f, color);
        x -= widthOf(SEP, size, bold, f);
      }
    });
    return;
  }
  drawRun(page, text, right, y, size, bold, f, color);
}

function drawRun(page: PDFPage, text: string, right: number, y: number, size: number, bold: boolean, f: Fonts, color: ReturnType<typeof rgb>) {
  const visual = visualRtl(text);
  let x = right - widthOf(visual, size, bold, f);
  for (const p of pieces(visual, bold, f)) {
    const t = p.font === f.he || p.font === f.heBold ? [...p.text].reverse().join("") : p.text;
    page.drawText(t, { x, y, size, font: p.font, color });
    x += p.font.widthOfTextAtSize(p.text, size);
  }
}


async function signatureImage(doc: PDFDocument, dataUrl: string): Promise<PDFImage | null> {
  const m = /^data:image\/(png|jpe?g);base64,(.+)$/i.exec(dataUrl);
  if (!m) return null;
  try {
    const bytes = Buffer.from(m[2]!, "base64");
    return m[1]!.toLowerCase() === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  } catch {
    return null;
  }
}

export async function poPdf(input: PoPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const embed = (b64: string) => doc.embedFont(Buffer.from(b64, "base64"), { subset: true });
  const f: Fonts = { he: await embed(HEEBO_PDF.hebrewRegular), heBold: await embed(HEEBO_PDF.hebrewBold), la: await embed(HEEBO_PDF.latinRegular), laBold: await embed(HEEBO_PDF.latinBold) };
  doc.setTitle(`הזמנת רכש ${input.numberText}`);
  doc.setCreator("GOLD FLOW");
  const [W, H] = A4;
  const right = W - M;
  const left = M;
  // צבעי המסמכים (BRAND ב־delivery-docs.tsx)
  const ink = rgb(0.114, 0.165, 0.267);
  const gold = rgb(0.788, 0.635, 0.153);
  const soft = rgb(0.965, 0.957, 0.933);
  const lineC = rgb(0.851, 0.827, 0.761);
  const muted = rgb(0.42, 0.447, 0.502);
  const red = rgb(0.7, 0.14, 0.14);
  const white = rgb(1, 1, 1);
  let page = doc.addPage(A4);
  let y = H - M;
  const rule = (x1: number, x2: number, yy: number, w = 0.6, color = lineC) => page.drawLine({ start: { x: x1, y: yy }, end: { x: x2, y: yy }, thickness: w, color });
  const footer = () => {
    rule(left, right, M - 6, 0.5);
    drawRight(page, "מסמך ממוחשב · הופק ב־GOLD FLOW", right, M - 18, 7.5, false, f, muted);
  };

  // ראש המסמך: הלוגו משמאל, שם החברה ופרטיה מימין, קו זהב (Letterhead)
  const [company, ...rest] = input.letterhead.length ? input.letterhead : [""];
  const mark = await doc.embedJpg(Buffer.from(LETTER_MARK_JPG, "base64")).catch(() => null);
  const markH = 36;
  if (mark) page.drawImage(mark, { x: left, y: y - markH, width: (mark.width / mark.height) * markH, height: markH });
  if (company) drawRight(page, company, right, y - 16, 15, true, f, ink);
  rest.slice(0, 3).forEach((l, i) => drawRight(page, l, right, y - 30 - i * 11, 8, false, f, muted));
  y -= Math.max(markH, 30 + Math.max(0, Math.min(3, rest.length) - 1) * 11) + 8;
  rule(left, right, y, 2, gold);

  // כותרת: "הזמנת רכש" ותאריך מימין, המספר בתיבה משמאל (DocTitle)
  y -= 34;
  drawRight(page, "הזמנת רכש", right, y, 22, true, f, ink);
  drawRight(page, `תאריך ${fmtDate(input.docDate)}`, right, y - 20, 11, false, f, ink);
  const tagW = widthOf(input.numberText, 13, true, f) + 28;
  page.drawRectangle({ x: left, y: y - 10, width: tagW, height: 26, borderColor: ink, borderWidth: 1.4 });
  page.drawText(input.numberText, { x: left + 14, y: y - 1, size: 13, font: f.laBold, color: ink });
  // PURCHASING-V2 (קבלה בסריקה): QR של מספר ההזמנה ליד המספר — המחסנאי סורק אותו מהדף שמגיע עם המשטחים
  try {
    const QRCode = (await import("qrcode")).default;
    const png = await QRCode.toBuffer(input.numberText, { type: "png", margin: 0, width: 160, errorCorrectionLevel: "M" });
    const qr = await doc.embedPng(png);
    page.drawImage(qr, { x: left + tagW + 10, y: y - 22, width: 44, height: 44 });
  } catch {
    // בלי QR — ההזמנה נשארת כמו קודם
  }
  y -= 38;

  // כרטיס "לכבוד" (כמו כרטיס הלקוח) עם תג הדחיפות
  const cardH = 52;
  page.drawRectangle({ x: left, y: y - cardH, width: right - left, height: cardH, color: soft, borderColor: lineC, borderWidth: 0.6 });
  drawRight(page, "לכבוד", right - 10, y - 13, 7.5, true, f, gold);
  drawRight(page, input.supplierName || input.supplierKey, right - 10, y - 28, 12, true, f, ink);
  drawRight(page, `מפתח ספק ${input.supplierKey} · מחסן 1`, right - 10, y - 43, 9, false, f, ink);
  const urgent = input.urgency === "urgent";
  const badge = urgent ? "דחוף" : "רגיל";
  const bw = widthOf(badge, 8.5, true, f) + 16;
  page.drawRectangle({ x: left + 10, y: y - 20, width: bw, height: 14, color: urgent ? red : white, borderColor: urgent ? red : muted, borderWidth: 0.6 });
  drawRight(page, badge, left + 10 + bw - 8, y - 16, 8.5, true, f, urgent ? white : muted);
  // "דחיפות: רגיל / דחוף" — אותה מילה כמו במייל (urgencyLine, po-urgency.test)
  drawRight(page, "דחיפות:", left + 10 + bw + 4 + widthOf("דחיפות:", 7.5, false, f), y - 16, 7.5, false, f, muted);
  y -= cardH + 14;

  // הטבלה, מימין לשמאל. המטבע בתוך התאים; ת. אספקה רק כשיש
  const view = poDoc(input.lines, fmtDate, input.vatRate ?? VAT_RATE);
  const cols = [
    { key: "n", title: "#", width: 18 },
    { key: "key", title: "מק״ט", width: 70 },
    { key: "name", title: "פריט", width: 0 },
    { key: "qty", title: "כמות", width: 58 },
    { key: "price", title: "מחיר", width: 62 },
    { key: "total", title: "סה״כ", width: 74 },
    ...(view.showDue ? [{ key: "due", title: "ת. אספקה", width: 58 }] : []),
  ];
  cols[2]!.width = right - left - cols.reduce((s, c) => s + c.width, 0);
  const SIZE = 9.5;
  const LINE = 12.5;
  const PAD = 5;
  const totalRight = right - cols.slice(0, cols.findIndex((c) => c.key === "total")).reduce((s, c) => s + c.width, 0);
  const head = () => {
    const h = LINE + PAD * 2;
    page.drawRectangle({ x: left, y: y - h, width: right - left, height: h, color: soft });
    let x = right;
    for (const c of cols) {
      drawRight(page, c.title, x - PAD, y - PAD - SIZE + 1, 8.5, true, f, ink);
      x -= c.width;
    }
    rule(left, right, y - h, 0.8, ink);
    y -= h;
  };
  head();
  for (const r of view.rows) {
    const nameW = cols[2]!.width - PAD * 2;
    const nameLines = wrapWords(r.name, nameW, (s) => widthOf(s, SIZE, true, f));
    const detailLines = r.details ? wrapWords(r.details, nameW, (s) => widthOf(s, 8.5, false, f)) : [];
    const cells: Record<string, string[]> = { n: [String(r.n)], key: [r.key], qty: [r.qty], price: [r.price], total: [r.total], due: [r.due] };
    const rows = Math.max(1, nameLines.length + detailLines.length);
    const h = rows * LINE + PAD * 2;
    if (y - h < M + 190) {
      footer();
      page = doc.addPage(A4);
      y = H - M;
      drawRight(page, `הזמנת רכש ${input.numberText} (המשך)`, right, y - 12, 12, true, f, ink);
      y -= 26;
      head();
    }
    let x = right;
    for (const c of cols) {
      if (c.key === "name") {
        nameLines.forEach((t, k) => drawRight(page, t, x - PAD, y - PAD - SIZE - k * LINE, SIZE, true, f, ink));
        detailLines.forEach((t, k) => drawRight(page, t, x - PAD, y - PAD - SIZE - (nameLines.length + k) * LINE, 8.5, false, f, muted));
      } else drawRight(page, cells[c.key]![0] ?? "", x - PAD, y - PAD - SIZE, SIZE, c.key === "total", f, ink);
      x -= c.width;
    }
    rule(left, right, y - h);
    y -= h;
  }

  // סכומים מתחת לעמודת הסה״כ (כמו בהצעת המחיר): לפני מע״מ, מע״מ 18%, סה״כ לתשלום
  y -= 6;
  const totalLeft = totalRight - cols.find((c) => c.key === "total")!.width;
  const labelRight = totalRight + cols.filter((c) => c.key === "qty" || c.key === "price").reduce((n, c) => n + c.width, 0) - PAD;
  for (const t of view.totals) {
    const rowsT: [string, string, boolean][] = [
      ["סה״כ לפני מע״מ", t.net, false],
      [VAT_LABEL, t.vat, false],
      ["סה״כ לתשלום", t.gross, true],
    ];
    for (const [label, value, bold] of rowsT) {
      if (bold) {
        rule(totalLeft, labelRight + PAD, y - 2, 1.2, gold);
        y -= 4;
      }
      if (label === VAT_LABEL) {
        // "18%" לבד, משמאל למילה — בתוך שורה אחת ה־% מתהפך ("%18", נראה בדוגמה 29.11)
        drawRight(page, "מע״מ", labelRight, y - 11, 9.5, false, f, ink);
        drawRight(page, `${Math.round((input.vatRate ?? VAT_RATE) * 100)}%`, labelRight - widthOf("מע״מ ", 9.5, false, f), y - 11, 9.5, false, f, ink);
      } else drawRight(page, label, labelRight, y - 11, bold ? 10.5 : 9.5, bold, f, ink);
      drawRight(page, value, totalRight - PAD, y - 11, bold ? 10.5 : 9.5, bold, f, ink);
      y -= bold ? 17 : 14;
    }
    y -= 4;
  }

  // הערות ובקשת האישור: תיבה שקטה (לא אדומה)
  y -= 8;
  const noteLines = [
    ...(input.note ? wrapWords(input.note, right - left - 20, (s) => widthOf(s, 9.5, false, f)) : []),
    ...wrapWords(`${input.confirmText}${input.confirmText.trim().endsWith(".") ? "" : "."} נא לאשר תאריך אספקה${urgent ? " לפי הדחיפות" : ""}.`, right - left - 20, (s) => widthOf(s, 9.5, false, f)),
  ];
  const boxH = noteLines.length * 13 + 24;
  page.drawRectangle({ x: left, y: y - boxH, width: right - left, height: boxH, color: soft, borderColor: lineC, borderWidth: 0.6 });
  drawRight(page, "הערות", right - 10, y - 12, 7.5, true, f, gold);
  noteLines.forEach((l, i) => drawRight(page, l, right - 10, y - 26 - i * 13, 9.5, false, f, ink));
  y -= boxH + 22;

  // חתימה: של מי שאישר, ושם החברה מתחתיה (CompanySignature)
  const sig = input.signer.image ? await signatureImage(doc, input.signer.image) : null;
  if (sig) {
    const w = Math.min(140, sig.width);
    const h = Math.min(60, (sig.height / sig.width) * w);
    page.drawImage(sig, { x: right - w, y: y - h, width: (sig.width / sig.height) * h, height: h });
    y -= h + 4;
  } else y -= 26;
  rule(right - 170, right, y, 0.6, ink);
  drawRight(page, input.signer.name, right, y - 12, 10, true, f, ink);
  if (company) drawRight(page, company, right, y - 25, 8.5, false, f, muted);
  footer();
  return doc.save();
}
