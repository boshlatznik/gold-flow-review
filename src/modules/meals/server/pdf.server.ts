/**
 * ההזמנה למסעדה כקובץ PDF (בעלים 12.11.2026: "ייצא כקובץ PDF עם שם כל עובד בטבלה עם תאריך היום למעלה. כל עובד לפי מה שהזמין").
 * דף A4, עברית מימין לשמאל: כותרת, יום ותאריך, וטבלה — מס׳, עובד, מנות, הערה. בלי סיכום לפי מנה (בעלים 12.11: "מיותר. רק טבלה").
 * הכול בעברית: שמות המנות בעברית, וההערה כפי שתורגמה לעברית (kitchenNote).
 * משמש את כפתור "PDF למסעדה" במסך "היום" ואת הבוט (/api/meals-bot/order.pdf).
 */
import { PDFDocument, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { HEEBO_PDF } from "@/lib/mes/fonts/heebo-pdf.server";
import { visualRtl, wrapWords } from "@/lib/mes/rules/bidi-line";
import { fileDate, fmtDate } from "@/lib/mes/rules/dates";
import { kitchenNote, orderLabel, type MealCategory, type MealOrder } from "@/modules/meals/rules/meals";

const A4: [number, number] = [595.28, 841.89];
const M = 36;
const HEBREW = /[֐-׿יִ-ﭏ]/;

type Fonts = { he: PDFFont; heBold: PDFFont; la: PDFFont; laBold: PDFFont };

/** קטעים לפי גופן: אותיות עבריות בגופן העברי, כל השאר בגופן הלטיני */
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

function widthOf(text: string, size: number, bold: boolean, f: Fonts): number {
  return pieces(text, bold, f).reduce((w, p) => w + p.font.widthOfTextAtSize(p.text, size), 0);
}

/** שורה מיושרת לימין: right הוא הקצה הימני */
function drawRight(page: PDFPage, text: string, right: number, y: number, size: number, bold: boolean, f: Fonts) {
  const visual = visualRtl(text);
  let x = right - widthOf(visual, size, bold, f);
  for (const p of pieces(visual, bold, f)) {
    // fontkit מסדר בעצמו קטע עברי מימין לשמאל: מקבל אותו בסדר הלוגי (הפוך לסדר החזותי שכבר חושב)
    const text = p.font === f.he || p.font === f.heBold ? [...p.text].reverse().join("") : p.text;
    page.drawText(text, { x, y, size, font: p.font, color: rgb(0, 0, 0) });
    x += p.font.widthOfTextAtSize(p.text, size);
  }
}

const weekday = (ymd: string) => new Intl.DateTimeFormat("he-IL", { weekday: "long", timeZone: "UTC" }).format(new Date(`${ymd}T12:00:00Z`));

/** שורת סימון הבוט בראש הפקס (בעלים 15.11: כלל קבוע) — הגופן בלי אימוג'י, אז הרובוט מצויר */
export const FAX_BANNER = "נשלח אוטומטית ממערכת Gold Flow – אות הזהב";

export async function restaurantPdf(input: { plantName: string; day: string; orders: MealOrder[]; menu?: MealCategory[]; banner?: boolean }): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const embed = (b64: string) => doc.embedFont(Buffer.from(b64, "base64"), { subset: true });
  const f: Fonts = { he: await embed(HEEBO_PDF.hebrewRegular), heBold: await embed(HEEBO_PDF.hebrewBold), la: await embed(HEEBO_PDF.latinRegular), laBold: await embed(HEEBO_PDF.latinBold) };
  doc.setTitle(`הזמנת צהריים ${fmtDate(input.day)}`);
  doc.setCreator("GOLD FLOW");

  const [W, H] = A4;
  const right = W - M;
  const left = M;
  // עמודות מימין לשמאל: מס׳ · עובד · מנות · הערה
  const cols = [
    { key: "n", title: "#", width: 28 },
    { key: "name", title: "עובד", width: 120 },
    { key: "items", title: "מנות", width: 0 },
    { key: "note", title: "הערה", width: 135 },
  ];
  cols[2]!.width = right - left - cols.reduce((s, c) => s + c.width, 0);
  const SIZE = 11;
  const LINE = 15;
  const PAD = 5;

  let page = doc.addPage(A4);
  let y = H - M;
  const line = (x1: number, y1: number, x2: number, y2: number, w = 0.6) => page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: w, color: rgb(0, 0, 0) });

  /** רובוט קטן: ראש, עיניים, אנטנה — מצויר בקווים, כי בגופן אין 🤖 */
  function robot(x: number, yTop: number, size: number) {
    const k = rgb(0, 0, 0);
    page.drawRectangle({ x, y: yTop - size, width: size, height: size * 0.8, borderColor: k, borderWidth: 0.8 });
    page.drawCircle({ x: x + size * 0.32, y: yTop - size * 0.55, size: size * 0.09, color: k });
    page.drawCircle({ x: x + size * 0.68, y: yTop - size * 0.55, size: size * 0.09, color: k });
    page.drawLine({ start: { x: x + size * 0.3, y: yTop - size * 0.82 }, end: { x: x + size * 0.7, y: yTop - size * 0.82 }, thickness: 0.8, color: k });
    page.drawLine({ start: { x: x + size / 2, y: yTop - size * 0.2 }, end: { x: x + size / 2, y: yTop }, thickness: 0.8, color: k });
    page.drawCircle({ x: x + size / 2, y: yTop + size * 0.06, size: size * 0.07, color: k });
  }

  function header(first: boolean) {
    if (first && input.banner) {
      const size = 10;
      drawRight(page, FAX_BANNER, right - size - 5, y - 9, 9, false, f);
      robot(right - size, y, size);
      y -= 18;
    }
    if (first) {
      drawRight(page, `הזמנת צהריים · ${input.plantName}`, right, y - 20, 20, true, f);
      y -= 34;
      drawRight(page, `${weekday(input.day)} · ${fmtDate(input.day)}`, right, y - 16, 16, true, f);
      y -= 26;
      drawRight(page, `סה״כ ${input.orders.length} מנות`, right, y - 12, 12, false, f);
      y -= 24;
    } else {
      drawRight(page, `הזמנת צהריים · ${fmtDate(input.day)} (המשך)`, right, y - 12, 12, true, f);
      y -= 22;
    }
    // שורת כותרות הטבלה
    const h = LINE + PAD * 2;
    page.drawRectangle({ x: left, y: y - h, width: right - left, height: h, color: rgb(0.9, 0.9, 0.9) });
    let x = right;
    for (const c of cols) {
      drawRight(page, c.title, x - PAD, y - PAD - SIZE, SIZE, true, f);
      x -= c.width;
    }
    rowBorders(y, h);
    y -= h;
  }

  function rowBorders(top: number, h: number) {
    line(left, top, right, top);
    line(left, top - h, right, top - h);
    let x = right;
    line(x, top, x, top - h);
    for (const c of cols) {
      x -= c.width;
      line(x, top, x, top - h);
    }
  }

  header(true);
  input.orders.forEach((o, i) => {
    const cells: Record<string, string[]> = {
      n: [String(i + 1)],
      name: wrapWords(orderLabel(o), cols[1]!.width - PAD * 2, (s) => widthOf(s, SIZE, true, f)),
      items: wrapWords(o.items.map((it) => it.name).join(", "), cols[2]!.width - PAD * 2, (s) => widthOf(s, SIZE, false, f)),
      note: wrapWords(kitchenNote(o), cols[3]!.width - PAD * 2, (s) => widthOf(s, SIZE, false, f)),
    };
    const rows = Math.max(...Object.values(cells).map((c) => c.length));
    const h = rows * LINE + PAD * 2;
    if (y - h < M + 20) {
      page = doc.addPage(A4);
      y = H - M;
      header(false);
    }
    let x = right;
    for (const c of cols) {
      cells[c.key]!.forEach((text, r) => drawRight(page, text, x - PAD, y - PAD - SIZE - r * LINE, SIZE, c.key === "name", f));
      x -= c.width;
    }
    rowBorders(y, h);
    y -= h;
  });

  if (!input.orders.length) drawRight(page, "אין הזמנות היום", right, y - 30, 14, true, f);
  return doc.save();
}

/** שם הקובץ: הזמנת-צהריים-12-11-2026.pdf */
export const restaurantPdfName = (day: string) => `הזמנת-צהריים-${fileDate(day).replace(/\./g, "-")}.pdf`;
