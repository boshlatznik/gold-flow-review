/**
 * טלפון במצב כהה (בעלים 11.11: "טלפון שנמצא ב DARK MODE - הוא מדפיס שלטים בשחור").
 * לאתר אין מצב כהה, אבל דפדפן כמו Samsung Internet מכהה כל אתר בכוח, ואתר לא יכול לבטל את זה.
 * הצילום של השלט יוצא הפוך: רקע שחור ואותיות בהירות, ובמדפסת זה דף שחור.
 * שלט, תווית ודף הם דיו כהה על נייר לבן — אף אחד מהם לא כהה ברובו. צילום שיצא כהה ברובו מתהפך בחזרה, נקודה נקודה.
 */

/** כהה = בהירות מתחת לחצי; צילום שיותר מחציו כהה הוא צילום שהדפדפן הכהה */
const DARK_LUM = 128;
const DARK_SHARE = 0.5;

/** האם הצילום יצא כהה ברובו. דוגמה של נקודה אחת מכל כמה, מספיק לרוב ומהיר גם לדף A4 */
export function looksDarkened(pixels: Uint8ClampedArray): boolean {
  const count = pixels.length / 4;
  const step = Math.max(1, Math.floor(count / 40000));
  let dark = 0;
  let seen = 0;
  for (let p = 0; p < count; p += step) {
    const i = p * 4;
    seen++;
    if (0.299 * pixels[i]! + 0.587 * pixels[i + 1]! + 0.114 * pixels[i + 2]! < DARK_LUM) dark++;
  }
  return seen > 0 && dark / seen > DARK_SHARE;
}

/** מחזיר את הצילום לצבעים של הנייר אם הדפדפן הכהה אותו. ישירות בנקודות (putImageData), בלי ציור שהדפדפן יכהה שוב */
export function undoForcedDark(canvas: HTMLCanvasElement): boolean {
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx || !canvas.width || !canvas.height) return false;
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const px = image.data;
  if (!looksDarkened(px)) return false;
  for (let i = 0; i < px.length; i += 4) {
    px[i] = 255 - px[i]!;
    px[i + 1] = 255 - px[i + 1]!;
    px[i + 2] = 255 - px[i + 2]!;
  }
  ctx.putImageData(image, 0, 0);
  return true;
}
