/**
 * עיגול אדום סביב שורה לא ברורה בתמונת התפריט (מפרט האוטומציה 7.4: "אסור לשאול בטקסט בלבד").
 * JPEG בלבד (מה שוואטסאפ שולח), ב־JavaScript בלבד (jpeg-js), בלי ספריות מקומיות: אותו קוד בשרת ובבדיקות.
 * התיבה יחסית לתמונה (0..1). העיגול הוא אליפסה עבה מעט מסביב לתיבה, כדי שלא יסתיר את הכתב.
 */
import jpeg from "jpeg-js";

export type Box = { x: number; y: number; w: number; h: number };

/** מחזיר JPEG חדש עם האליפסה, או null כשהקובץ לא JPEG שאפשר לקרוא */
export function markLine(bytes: Uint8Array, box: Box): Buffer | null {
  let img: { width: number; height: number; data: Uint8Array };
  try {
    img = jpeg.decode(bytes, { useTArray: true, maxMemoryUsageInMB: 512, formatAsRGBA: true });
  } catch {
    return null;
  }
  const { width: W, height: H, data } = img;
  if (!W || !H) return null;
  const cx = (box.x + box.w / 2) * W;
  const cy = (box.y + box.h / 2) * H;
  // קצת מעבר לתיבה, כדי שהקו לא יעבור על האותיות
  const rx = Math.max(12, (box.w / 2) * W * 1.15 + 10);
  const ry = Math.max(12, (box.h / 2) * H * 1.6 + 10);
  const thick = Math.max(4, Math.round(Math.min(W, H) / 180));
  const x0 = Math.max(0, Math.floor(cx - rx - thick));
  const x1 = Math.min(W - 1, Math.ceil(cx + rx + thick));
  const y0 = Math.max(0, Math.floor(cy - ry - thick));
  const y1 = Math.min(H - 1, Math.ceil(cy + ry + thick));
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx;
      const dy = (y - cy) / ry;
      // המרחק מקו האליפסה, בפיקסלים בקירוב
      const d = Math.abs(Math.sqrt(dx * dx + dy * dy) - 1) * Math.min(rx, ry);
      if (d > thick / 2) continue;
      const i = (y * W + x) * 4;
      data[i] = 230;
      data[i + 1] = 20;
      data[i + 2] = 20;
      data[i + 3] = 255;
    }
  }
  return Buffer.from(jpeg.encode({ width: W, height: H, data }, 85).data);
}
