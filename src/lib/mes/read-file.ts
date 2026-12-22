/**
 * הצד של הדפדפן בקורא הקבצים של המערכת: הקטנת צילום לפני ההעלאה, וקריאת הזרם של readOrderStream (שורות JSON).
 * מסך פתיחת ההזמנה (onPickFile) ומפעל הניסיון (צילום אריזה / מסמך הזמנה) עוברים באותו קורא — אין קורא נוסף.
 *
 * לא עושה: לא מחליט מה לעשות עם מה שזוהה (המסך).
 */
import { readOrderStream } from "@/lib/mes/api";
import type { PulledOrder } from "@/lib/mes/po-read";

export type PreparedFile = { name: string; mime: string; data: string };

/** צילום: מוקטן לצלע ארוכה של 2000 פיקסל ו־JPEG 0.85 (מספיק לקריאת מק״טים). PDF ותמונה קטנה — כמו שהם */
export async function shrinkPhoto(file: File): Promise<PreparedFile> {
  const asData = (blob: Blob) =>
    new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const raw = String(reader.result ?? "");
        resolve(raw.slice(raw.indexOf(",") + 1));
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  const mime = file.type || "application/octet-stream";
  const isPhoto = /^image\/(jpeg|png|webp)$/.test(mime);
  if (!isPhoto || file.size < 900_000) return { name: file.name, mime, data: await asData(file) };
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob) throw new Error("no blob");
    return { name: file.name.replace(/\.\w+$/, ".jpg"), mime: "image/jpeg", data: await asData(blob) };
  } catch {
    return { name: file.name, mime, data: await asData(file) };
  }
}

/** אירוע בזרם הקריאה: partial / wait / done / idle / error, ובמפעל ניסיון גם trial (מזהה הקריאה, כמה נוצלו) */
export type ReadEventLine = {
  type: string;
  stage?: string;
  pulled?: PulledOrder | null;
  message?: string;
  existing?: string;
  fileId?: string;
  used?: number;
  limit?: number;
};

/** קורא קובץ דרך readOrderStream ומעביר כל אירוע. kind: אריזה או מסמך הזמנה (נרשם בקריאה של מפעל ניסיון) */
export async function readFileEvents(prepared: PreparedFile, kind: "pack" | "order", onEvent: (event: ReadEventLine) => void, signal?: AbortSignal): Promise<void> {
  const res = (await readOrderStream({ data: { ...prepared, kind }, signal })) as unknown as Response;
  if (!res.body) throw new Error("empty");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) if (line.trim()) onEvent(JSON.parse(line) as ReadEventLine);
  }
  if (buffer.trim()) onEvent(JSON.parse(buffer) as ReadEventLine);
}
