/**
 * משטח החתימה המשותף (הבעלים 2.12: "משטח החתימה בכל מסך הופך ל־3/4 ממסך הטלפון, גם באפליקציית הנהג, ובכל מקום שאפשר לחתום";
 * מפרט docs/specs/whatsapp-sign.md §9). כאן רק החשבון, בלי דפדפן: מתי יש מספיק דיו, ביטול קו, ואיזה חלק מהמשטח נשמר ובאיזה גודל.
 * הנקודות בפיקסלים של המסך (CSS), לא של הקנבס.
 */

export type Point = { x: number; y: number };
export type Stroke = Point[];
export type Box = { x: number; y: number; w: number; h: number };

/** כמו קודם בכל המשטחים: לפחות 12 תנועות של האצבע או העכבר */
export const MIN_POINTS = 12;
/** והדיו תופס לפחות 40 × 15 פיקסלים — נקודה או קו קצר אינם חתימה */
export const MIN_INK_W = 40;
export const MIN_INK_H = 15;
/** שוליים סביב הדיו בתמונה שנשמרת */
export const MARGIN = 16;
/** התמונה הנשמרת לא גדולה מזה (כך היא תמיד מתחת ל־MAX_PNG של השרת, 400 KB ב־base64) */
export const MAX_OUT_W = 1000;
export const MAX_OUT_H = 500;
/** גובה המשטח: 75% מגובה המסך, ובמחשב לא יותר מ־600 */
export const PAD_VH = 75;
export const PAD_MAX_DESKTOP = 600;
export const PAD_MIN = 220;

/** מספר התנועות בכל הקווים (הנקודה הראשונה של כל קו היא הנחת האצבע, לא תנועה) */
export function movesOf(strokes: readonly Stroke[]): number {
  return strokes.reduce((n, s) => n + Math.max(0, s.length - 1), 0);
}

/** המלבן שהדיו תופס, או null כשאין דיו */
export function inkBox(strokes: readonly Stroke[]): Box | null {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const s of strokes)
    for (const p of s) {
      x0 = Math.min(x0, p.x);
      y0 = Math.min(y0, p.y);
      x1 = Math.max(x1, p.x);
      y1 = Math.max(y1, p.y);
    }
  return x0 === Infinity ? null : { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** יש חתימה: מספיק תנועות, ודיו שתופס מספיק מקום */
export function hasSignature(strokes: readonly Stroke[]): boolean {
  const box = inkBox(strokes);
  return Boolean(box && movesOf(strokes) >= MIN_POINTS && box.w >= MIN_INK_W && box.h >= MIN_INK_H);
}

/** ביטול הקו האחרון */
export function undoStroke(strokes: readonly Stroke[]): Stroke[] {
  return strokes.slice(0, -1);
}

/**
 * מה נשמר: הדיו עם שוליים, בתוך המשטח (w × h), מוקטן כך שייכנס ב־MAX_OUT. scale ≤ 1 (לא מגדילים).
 * crop בפיקסלים של המסך; out בפיקסלים של התמונה.
 */
export function exportPlan(strokes: readonly Stroke[], w: number, h: number): { crop: Box; out: { w: number; h: number }; scale: number } | null {
  const box = inkBox(strokes);
  if (!box || w <= 0 || h <= 0) return null;
  const x = Math.max(0, Math.floor(box.x - MARGIN));
  const y = Math.max(0, Math.floor(box.y - MARGIN));
  const cw = Math.max(1, Math.min(w, Math.ceil(box.x + box.w + MARGIN)) - x);
  const ch = Math.max(1, Math.min(h, Math.ceil(box.y + box.h + MARGIN)) - y);
  const scale = Math.min(1, MAX_OUT_W / cw, MAX_OUT_H / ch);
  return { crop: { x, y, w: cw, h: ch }, out: { w: Math.max(1, Math.round(cw * scale)), h: Math.max(1, Math.round(ch * scale)) }, scale };
}

/** גובה המשטח בפיקסלים: 75% מגובה החלון; במחשב (מסך רחב, עכבר) לא יותר מ־600; אף פעם לא פחות מ־220 */
export function padHeight(viewportH: number, desktop: boolean): number {
  const h = Math.round((viewportH * PAD_VH) / 100);
  return Math.max(PAD_MIN, desktop ? Math.min(PAD_MAX_DESKTOP, h) : h);
}

/** צפיפות הקנבס: לפי המסך, עד פי 2 (חד מספיק, וקל) */
export const canvasRatio = (dpr: number) => Math.min(2, Math.max(1, dpr || 1));
