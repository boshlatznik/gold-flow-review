/**
 * בדפדפן: דפי A4 (תעודת משלוח, C.O.C) → תמונות PNG, לשליחה לסוכן ההדפסה.
 * 200dpi: חד מספיק לטקסט ולוגו, וקטן מספיק לעבור בבקשה אחת (כ־300KB לעמוד).
 */
import { toCanvas } from "html-to-image";
import { afterPaint } from "@/lib/next-paint";
import { undoForcedDark } from "./raster-dark";

const A4_WIDTH_MM = 210;

/**
 * הדף מצולם לבד, אז השוליים שלו לא אמורים להשפיע. בטלפון (בעלים 9.11, 192893/1/2) הדף רחב מהחלון ובעברית הוא גולש שמאלה,
 * הדפדפן מדווח על שוליים שליליים, והם הועתקו לתמונה: השלט יצא מוזז שמאלה וחתוך. מהמחשב אותו שלט יצא תקין.
 */
const NO_MARGIN = { margin: "0" };

/**
 * תמונה שלא נטענה בדף לא נכנסת לצילום. html-to-image מוריד כל תמונה מחדש, ותמונה שההורדה שלה נכשלת מקבלת src ריק —
 * ואז הצילום כולו נופל ("לא הצלחתי להכין את הדפים"). כך נפלה כל הדפסת תעודת משלוח דרך סוכן ההדפסה: בתעודה יש חתימת חברה
 * (/brand/signature.png) שאין לה קובץ, ובמסך היא פשוט מוסתרת (בעלים 29.10: "אישור הדפסה אינו עובד", מדפסת משרד ב).
 */
function loadedOnly(node: HTMLElement): boolean {
  return !(node instanceof HTMLImageElement && node.complete && node.naturalWidth === 0);
}

/** ואם בכל זאת הורדה נכשלת באמצע הצילום — פיקסל שקוף במקום התמונה, לא כישלון של הדף */
const BLANK_PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

/**
 * דפים שמוסתרים במסך (העותקים להדפסה) מוצגים לרגע מחוץ למסך כדי לצלם אותם.
 * גם דף רחב מהמקום שלו (בטלפון, בעברית): הוא גולש שמאלה, והצילום יצא מוזז וחתוך (בעלים 9.11, 190943/1/1/1).
 * מחוץ למסך, ברוחב של דף שלם, אין גלישה ואין מה שתלוי ברוחב המסך.
 */
async function whileVisible<T>(node: HTMLElement, selector: string, fn: () => Promise<T>, widthMm = A4_WIDTH_MM): Promise<T> {
  const hidden = getComputedStyle(node).display === "none";
  const tooWide = !hidden && Array.from(node.querySelectorAll<HTMLElement>(selector)).some((sheet) => sheet.offsetWidth > (sheet.parentElement?.clientWidth ?? 0) + 1);
  if (!hidden && !tooWide) return fn();
  const before = node.getAttribute("style") ?? "";
  node.setAttribute("style", `${before};display:block;position:fixed;left:-100000px;top:0;width:${widthMm}mm${tooWide ? ";max-width:none;max-height:none;overflow:visible;padding:0;border:0" : ""}`);
  try {
    return await fn();
  } finally {
    node.setAttribute("style", before);
  }
}

/** fontCss: גופן מוטמע מראש (שלט משטח) — בלי סריקת גיליונות סגנון חיצוניים, שנתקעת לפעמים */
export async function sheetsToPng(container: HTMLElement, selector: string, dpi = 200, opts: { fontCss?: string } = {}): Promise<string[]> {
  await afterPaint();
  return whileVisible(container, selector, async () => {
    const nodes = Array.from(container.querySelectorAll<HTMLElement>(selector));
    const pages: string[] = [];
    for (const node of nodes) {
      // הלוגו: מחכים שייטען ומטמיעים אותו לפני הצילום. בלי זה שלט שיוצא מיד עם המשטח (50ms) יצא בלי לוגו ועם פרטי החברה
      // למטה (בעלים 15.11, 192891/1/1) — הצילום הוריד את התמונה שוב, ותמונה שעוד לא הגיעה נשארת ריקה בלי שגיאה
      await inlineImages(node);
      const ratio = ((A4_WIDTH_MM / 25.4) * dpi) / node.offsetWidth;
      const canvas = await toCanvas(node, {
        pixelRatio: ratio,
        backgroundColor: "#ffffff",
        cacheBust: true,
        style: NO_MARGIN,
        filter: loadedOnly,
        imagePlaceholder: BLANK_PIXEL,
        ...(opts.fontCss ? { fontEmbedCSS: opts.fontCss } : {}),
      });
      // טלפון במצב כהה: הדף יצא הפוך (raster-dark.ts)
      undoForcedDark(canvas);
      pages.push(canvas.toDataURL("image/png"));
    }
    return pages;
  });
}

/**
 * התמונות בדף (לוגו, שרטוט) — מחכים שייטענו ומטמיעים אותן בדף עצמו (data URL) לפני הצילום. בלי זה הלוגו יצא ריק ב־PDF
 * בטלפון (בעלים, 23.10: "אין לוגו ב PDF"): הצילום מוריד כל תמונה שוב, ותמונה שעוד לא נטענה / ההורדה נכשלה — נשארת ריקה
 * בלי שגיאה. תמונה שלא נטענה בכלל — נשארת כמו שהיא.
 */
async function inlineImages(node: HTMLElement): Promise<void> {
  for (const img of Array.from(node.querySelectorAll("img"))) {
    if (!img.src || img.src.startsWith("data:")) continue;
    // תמונה שכבר נכשלה (חתימת החברה, בלי קובץ) לא תשלח עוד אירוע: לחכות לה היה מעכב כל צילום ב־8 שניות
    if (!img.complete) {
      await new Promise<void>((done) => {
        img.addEventListener("load", () => done(), { once: true });
        img.addEventListener("error", () => done(), { once: true });
        window.setTimeout(done, 8000);
      });
    }
    if (!img.naturalWidth) continue;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      canvas.getContext("2d")?.drawImage(img, 0, 0);
      img.src = canvas.toDataURL(/\.jpe?g($|\?)/i.test(img.src) ? "image/jpeg" : "image/png", 0.92);
      await img.decode().catch(() => undefined);
    } catch {
      // תמונה מדומיין אחר (canvas נגוע) — נשארת כמו שהיא
    }
  }
}

/** דף שמשהו בו יוצא מעבר לקצה: מה שמעבר לקצה לא נכנס לצילום. הדף חייב להיות מצויר, לא display:none */
export function sheetsClipped(container: HTMLElement, selector: string): boolean {
  return Array.from(container.querySelectorAll<HTMLElement>(selector)).some((sheet) => {
    const bottom = sheet.getBoundingClientRect().bottom;
    return Array.from(sheet.querySelectorAll("*")).some((el) => el.getBoundingClientRect().bottom > bottom + 1);
  });
}

/** דפי A4 → JPEG (בתים), לצירוף כ־PDF למייל (מכתב הצעת מחיר). 150dpi: קריא, וקטן מספיק לבקשה אחת */
export async function sheetsToJpeg(container: HTMLElement, selector: string, dpi = 150, widthMm = A4_WIDTH_MM): Promise<Uint8Array[]> {
  return whileVisible(container, selector, async () => {
    const out: Uint8Array[] = [];
    for (const node of Array.from(container.querySelectorAll<HTMLElement>(selector))) {
      await inlineImages(node);
      const ratio = ((widthMm / 25.4) * dpi) / node.offsetWidth;
      const canvas = await toCanvas(node, { pixelRatio: ratio, backgroundColor: "#ffffff", cacheBust: true, style: NO_MARGIN, filter: loadedOnly, imagePlaceholder: BLANK_PIXEL });
      undoForcedDark(canvas);
      const url = canvas.toDataURL("image/jpeg", 0.88);
      const bin = atob(url.slice(url.indexOf(",") + 1));
      out.push(Uint8Array.from(bin, (ch) => ch.charCodeAt(0)));
    }
    return out;
  }, widthMm);
}
