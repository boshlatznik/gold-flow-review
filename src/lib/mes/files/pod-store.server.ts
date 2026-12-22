/**
 * חתימה / תעודה חתומה (deliveries.pod_data) ב־Blob במקום base64 במסד (מפרט 04, חלק ה־POD): 17MB על 318 שורות, ו־readDelivery שלח אותם
 * ללקוח בכל פתיחה של תעודה. הערך בעמודה: base64 (שורות ישנות) או הפניה "blob:plants/<מפעל>/pod/<תעודה>/<uuid>".
 *
 * כללי הכתיבה (אותו דפוס כמו #91 במיילים):
 *   • storePod מעלה לפני העסקה ולא זורק אף פעם: בלי Blob, בכשל העלאה או בתוכן שאינו תמונה/PDF תקין — מחזיר את ה־base64 (כלום לא הולך לאיבוד).
 *   • בתוך העסקה נכתבת רק ההפניה. עסקה שנכשלה (או שורה שלא עודכנה): discardPod מוחק את האובייקט שהועלה (best effort, לא זורק).
 *   • אובייקט לכל תעודה (בלי שיתוף בין תעודות): ניקוי של אחת לא יכול למחוק הוכחת מסירה של אחרת. הנתיב כולל uuid אקראי, לא ניתן לניחוש.
 *   • קובץ שמועלה בידי אדם (המשרד או ספק): checkPodUpload, רק PNG / JPEG / WEBP / HEIC / PDF לפי ה־magic bytes (לא לפי הסוג שהוצהר), עד תקרת גודל.
 */
import { MesError } from "@/lib/mes/api/core";
import { BLOB_PREFIX, removeStored, saveDataUrl } from "@/lib/mes/files/blob.server";
import { MAX_POD_BYTES, sniffBase64, type SafeType } from "@/lib/mes/files/file-type";
import { isSafePathname } from "@/lib/mes/files/safe-path";

/** מזהה תעודה שמותר להפוך לתיקייה ב־Blob: אותיות לטיניות, ספרות, מקף וקו תחתון בלבד (uuid, h-copy-1…). כל דבר אחר לא מועלה */
const POD_ID = /^[A-Za-z0-9_-]{1,80}$/;

/** הערך שנכתב ל־pod_data. base64 ריק או הפניה קיימת — כמו שהוא. לא זורק */
export async function storePod(plantId: string, deliveryId: string, base64: string, _mime = ""): Promise<string> {
  if (!base64 || base64.startsWith(BLOB_PREFIX)) return base64;
  // מזהה שנראה לא כמו מזהה תעודה (נקודות, לוכסנים, תווים מוזרים): לא יוצרים עבורו נתיב. נשאר base64 כמו קודם, ושום קובץ זר לא נוצר
  if (!POD_ID.test(deliveryId) || !isSafePathname(`plants/${plantId}/pod/${deliveryId}/x.bin`)) return base64;
  // סוג לפי התוכן: רק קובץ תקין עולה ל־Blob. אחר נשאר base64 כמו קודם (הקורא יציג אותו כקובץ להורדה, לא כתמונה)
  const type = sniffBase64(base64);
  if (!type) return base64;
  try {
    const saved = await saveDataUrl(plantId, `pod/${deliveryId}`, `data:${type.mime};base64,${base64}`);
    return saved.startsWith(BLOB_PREFIX) ? saved : base64;
  } catch {
    return base64;
  }
}

/** מוחק אובייקט שהועלה ועסקה שלא הושלמה לא השתמשה בו. best effort: לא זורק */
export async function discardPod(refs: (string | undefined)[]): Promise<void> {
  const blobs = refs.filter((r): r is string => Boolean(r && r.startsWith(BLOB_PREFIX)));
  if (blobs.length) await removeStored(blobs).catch(() => 0);
}

/**
 * בדיקת קובץ שמועלה בידי אדם (תעודה חתומה במשרד או אצל ספק): הסוג לפי ה־magic bytes, ולא לפי מה שהדפדפן הצהיר. מחזיר את הסוג הנכון, זורק עם הסבר.
 */
export function checkPodUpload(base64: string): SafeType {
  if (!/^[A-Za-z0-9+/=\s]+$/.test(base64)) throw new MesError("הקובץ לא תקין");
  const bytes = Math.floor((base64.replace(/\s/g, "").length * 3) / 4);
  if (bytes > MAX_POD_BYTES) throw new MesError("הקובץ גדול מדי (עד כ־4.5MB). צלמו שוב או שמרו PDF קטן יותר");
  const type = sniffBase64(base64);
  if (!type) throw new MesError("אפשר לקלוט תמונה (PNG, JPEG, WEBP, HEIC) או PDF בלבד");
  return type;
}
