/**
 * בדפדפן: תווית HTML → שורות רסטר של Brother QL ברוחב גליל 62 מ״מ (300dpi).
 * התווית מצוירת לרוחב (120×62 מ״מ), ומודפסת לאורך הגליל: כל עמודה בתמונה היא שורת רסטר אחת.
 * כך יש מקור אחד לעיצוב: מה שרואים במסך זה מה שיוצא במדפסת.
 */
import { toCanvas } from "html-to-image";
import { undoForcedDark } from "./raster-dark";

/** QL-820NWB/QL-800 בגליל 62 מ״מ: 720 נקודות בשורה (90 בתים), מתוכן 696 מודפסות, 12 שוליים בכל צד */
export const QL_LINE_BYTES = 90;
const PRINT_DOTS = 696;
const EDGE = 12;
/** גבוה = פיקסלים אפורים (קצוות של אותיות) נהיים שחורים: טקסט קטן לא נעלם במדפסת התרמית */
const THRESHOLD = 205;

export type RasterPage = { lines: string; rows: number };

function toBase64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(text);
}

/** הגובה של התווית הוא רוחב הגליל */
function ratioOf(node: HTMLElement): number {
  const ratio = PRINT_DOTS / node.offsetHeight;
  if (!Number.isFinite(ratio)) throw new Error("התווית לא במסך");
  return ratio;
}

/**
 * ציור של אלמנט. בלי fontCss (תווית מיכל, גופן Arial): בלי להטמיע את גופני האתר.
 * בכל תווית זה הוריד אותם מחדש ועיכב את ההדפסה (בעלים 3.11: "יש איטיות בהדפסה של המדבקות")
 */
function draw(node: HTMLElement, ratio: number, fontCss: string): Promise<HTMLCanvasElement> {
  // מצוירים לבד: השוליים היו דוחפים את הציור מחוץ לתמונה. גם תווית שלמה: בטלפון היא רחבה מהחלון, ובעברית השוליים שלה שליליים (page-raster.ts)
  return toCanvas(node, { pixelRatio: ratio, backgroundColor: "#ffffff", style: { margin: "0" }, ...(fontCss ? { fontEmbedCSS: fontCss } : { skipFonts: true }) });
}

/** תווית אחת. mirror: הכיוון שבו המדפסת מצפה לנקודות (כמו brother_ql: היפוך לרוחב הגליל). */
export async function labelToRaster(node: HTMLElement, mirror = true, fontCss = ""): Promise<RasterPage> {
  const canvas = await draw(node, ratioOf(node), fontCss);
  // טלפון במצב כהה: התווית יצאה הפוכה (raster-dark.ts)
  undoForcedDark(canvas);
  return canvasToRaster(canvas, mirror);
}

function canvasToRaster(canvas: HTMLCanvasElement, mirror: boolean): RasterPage {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("הדפדפן לא מאפשר לצייר את התווית");
  const { width, height } = canvas;
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const rows = width;
  const out = new Uint8Array(rows * QL_LINE_BYTES);
  const across = Math.min(height, PRINT_DOTS);
  for (let x = 0; x < width; x++) {
    // הקצה הימני של התווית יוצא ראשון, כמו סיבוב של 90° נגד כיוון השעון
    const line = width - 1 - x;
    for (let y = 0; y < across; y++) {
      const i = (y * width + x) * 4;
      const lum = 0.299 * pixels[i]! + 0.587 * pixels[i + 1]! + 0.114 * pixels[i + 2]!;
      if (lum >= THRESHOLD) continue;
      const dot = EDGE + (mirror ? PRINT_DOTS - 1 - y : y);
      out[line * QL_LINE_BYTES + (dot >> 3)]! |= 0x80 >> (dot & 7);
    }
  }
  return { lines: toBase64(out), rows };
}

/**
 * כל התוויות שבתוך מכל (למשל .box-sheet), לפי הסדר.
 * ציור תווית שלמה לוקח כשליש שנייה, ובמנה של תוויות מיכל הן זהות חוץ מ־QR, מספר המיכל והכמות (data-vary).
 * לכן התווית הראשונה מצוירת שלמה, ובכל אחת אחרת רק מה ששונה ממנה, במקום שלו. מה שרואים במסך זה עדיין מה שיוצא במדפסת.
 */
export async function labelsToRaster(container: HTMLElement, selector = ".box-label", mirror = true, fontCss = ""): Promise<RasterPage[]> {
  const nodes = Array.from(container.querySelectorAll<HTMLElement>(selector));
  const first = nodes[0];
  if (!first) return [];
  const ratio = ratioOf(first);
  const base = await draw(first, ratio, fontCss);
  // טלפון במצב כהה (raster-dark.ts): חלק שמצויר לבד מקבל רקע לבן ודיו בהיר, ואין דרך טובה להפוך רק אותו.
  // לכן אחרי תווית שיצאה כהה כל תווית מצוירת שלמה ומתהפכת בעצמה — איטי יותר, רק בטלפון כזה
  const darkened = undoForcedDark(base);
  const pages: RasterPage[] = [canvasToRaster(base, mirror)];
  const vary = (node: HTMLElement) => Array.from(node.querySelectorAll<HTMLElement>("[data-vary]"));
  const fixedText = (node: HTMLElement) => {
    const copy = node.cloneNode(true) as HTMLElement;
    for (const part of vary(copy)) part.remove();
    return copy.textContent;
  };
  const baseText = fixedText(first);
  const baseParts = vary(first);
  const origin = first.getBoundingClientRect();
  const places = baseParts.map((part) => {
    const box = part.getBoundingClientRect();
    const left = (box.left - origin.left) * ratio;
    const top = (box.top - origin.top) * ratio;
    // הציור בלי לגעת בנקודות שמסביב: הקו של המסגרת ליד הכמות נשאר כמו שהוא
    const x = Math.ceil(left);
    const y = Math.ceil(top);
    return { left: Math.round(left), top: Math.round(top), x, y, width: Math.floor(left + box.width * ratio) - x, height: Math.floor(top + box.height * ratio) - y };
  });
  for (const node of nodes.slice(1)) {
    const parts = vary(node);
    // תווית במבנה אחר, או שגם הקבוע בה שונה (פקע אחרת, "העתק"): מציירים אותה שלמה
    if (darkened || parts.length !== baseParts.length || !parts.length || fixedText(node) !== baseText) {
      pages.push(await labelToRaster(node, mirror, fontCss));
      continue;
    }
    const canvas = document.createElement("canvas");
    canvas.width = base.width;
    canvas.height = base.height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("הדפדפן לא מאפשר לצייר את התווית");
    ctx.drawImage(base, 0, 0);
    for (let i = 0; i < parts.length; i++) {
      if (parts[i]!.isEqualNode(baseParts[i]!)) continue;
      const place = places[i]!;
      const piece = await draw(parts[i]!, ratio, fontCss);
      ctx.save();
      ctx.beginPath();
      ctx.rect(place.x, place.y, place.width, place.height);
      ctx.clip();
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(place.x, place.y, place.width, place.height);
      ctx.drawImage(piece, place.left, place.top);
      ctx.restore();
    }
    pages.push(canvasToRaster(canvas, mirror));
  }
  return pages;
}
