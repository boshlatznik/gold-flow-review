/**
 * ניקוי תמונת חתימה (בעלים 3.11.2026: "ה AI צריך לנקות את החתימה שתיהיה שקופה ולשים מתחתיה את שם החברה"):
 * הרקע נעשה שקוף, גם בצילום עם צל ועל נייר לא לבן. הדיו נשאר בצבע שבו נכתב, והתמונה נחתכת לגבולות החתימה.
 * בלי מודל תמונה: מודל מצייר מחדש, וחתימה צריכה להישאר הקו של האדם עצמו. בלי מסד ובלי דפדפן, ולכן נבדק על פיקסלים.
 */
export type Pixels = { data: Uint8ClampedArray; width: number; height: number };

/** מה שנכתב מתחת לחתימה בהזמנה לספק */
export const SIGNATURE_COMPANY = "אות הזהב תעשיית אריזות ודפוס בע״מ";

/** גודל משבצת להערכת הנייר המקומי: קטן מספיק לצל, גדול יותר מעובי קו רגיל */
const CELL = 24;
/** ניגוד מול הנייר: מתחת ל־LOW זה נייר (גרעיניות, צל), מעל HIGH דיו מלא, וביניהם הקצה הרך של הקו */
const LOW = 0.22;
const HIGH = 0.5;
/** כתם קטן מזה הוא לכלוך על הנייר */
const MIN_SPECK = 6;
/** פחות מזה: אין בתמונה חתימה */
const MIN_INK = 30;

/** הנייר בכל משבצת: אחוזון 90 של הבהירות, והמקסימום עם השכנות, כדי שמשבצת שכולה דיו לא תיחשב נייר */
function paperMap(lum: Float32Array, width: number, height: number): (x: number, y: number) => number {
  const cols = Math.ceil(width / CELL);
  const rows = Math.ceil(height / CELL);
  const high = new Float32Array(cols * rows);
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const values: number[] = [];
      for (let y = row * CELL; y < Math.min(height, (row + 1) * CELL); y++)
        for (let x = col * CELL; x < Math.min(width, (col + 1) * CELL); x++) values.push(lum[y * width + x]!);
      values.sort((a, b) => a - b);
      high[row * cols + col] = values[Math.floor((values.length - 1) * 0.9)] ?? 255;
    }
  const paper = new Float32Array(cols * rows);
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      let top = 0;
      for (let r = Math.max(0, row - 1); r <= Math.min(rows - 1, row + 1); r++)
        for (let c = Math.max(0, col - 1); c <= Math.min(cols - 1, col + 1); c++) top = Math.max(top, high[r * cols + c]!);
      paper[row * cols + col] = top;
    }
  return (x, y) => paper[Math.floor(y / CELL) * cols + Math.floor(x / CELL)]!;
}

/** מוחק כתמים קטנים. מחזיר כמה פיקסלים של דיו נשארו */
function dropSpecks(alpha: Float32Array, width: number, height: number): number {
  const seen = new Uint8Array(alpha.length);
  let kept = 0;
  for (let start = 0; start < alpha.length; start++) {
    if (seen[start] || alpha[start] === 0) continue;
    const spot = [start];
    seen[start] = 1;
    for (let i = 0; i < spot.length; i++) {
      const at = spot[i]!;
      const x = at % width;
      const y = Math.floor(at / width);
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const next = ny * width + nx;
          if (seen[next] || alpha[next] === 0) continue;
          seen[next] = 1;
          spot.push(next);
        }
    }
    if (spot.length < MIN_SPECK) for (const at of spot) alpha[at] = 0;
    else kept += spot.length;
  }
  return kept;
}

/** החתימה על רקע שקוף, חתוכה לגבולותיה. null: אין בתמונה חתימה */
export function cleanSignature({ data, width, height }: Pixels): Pixels | null {
  const count = width * height;
  // תמונה שכבר שקופה: על נייר לבן, כדי ששקוף לא ייקרא כשחור
  const flat = new Float32Array(count * 3);
  const lum = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const a = data[i * 4 + 3]! / 255;
    for (let c = 0; c < 3; c++) flat[i * 3 + c] = data[i * 4 + c]! * a + 255 * (1 - a);
    lum[i] = 0.299 * flat[i * 3]! + 0.587 * flat[i * 3 + 1]! + 0.114 * flat[i * 3 + 2]!;
  }
  const paperAt = paperMap(lum, width, height);
  const alpha = new Float32Array(count);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const paper = paperAt(x, y);
      const contrast = paper > 0 ? (paper - lum[i]!) / paper : 0;
      alpha[i] = Math.max(0, Math.min(1, (contrast - LOW) / (HIGH - LOW)));
    }
  if (dropSpecks(alpha, width, height) < MIN_INK) return null;

  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      if (alpha[y * width + x] === 0) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  const MARGIN = 4;
  left = Math.max(0, left - MARGIN);
  top = Math.max(0, top - MARGIN);
  right = Math.min(width - 1, right + MARGIN);
  bottom = Math.min(height - 1, bottom + MARGIN);

  const outWidth = right - left + 1;
  const outHeight = bottom - top + 1;
  const out = new Uint8ClampedArray(outWidth * outHeight * 4);
  for (let y = top; y <= bottom; y++)
    for (let x = left; x <= right; x++) {
      const i = y * width + x;
      const a = alpha[i]!;
      if (a === 0) continue;
      const o = ((y - top) * outWidth + (x - left)) * 4;
      const paper = paperAt(x, y);
      // צבע הדיו בלי הנייר שנכנס לקצה הקו
      for (let c = 0; c < 3; c++) out[o + c] = (flat[i * 3 + c]! - (1 - a) * paper) / a;
      out[o + 3] = Math.round(a * 255);
    }
  return { data: out, width: outWidth, height: outHeight };
}
