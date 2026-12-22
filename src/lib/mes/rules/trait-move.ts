/**
 * קריאה חזרה של שינוי מאפיינים מהתנועה שלו. כל שמירה במסך ההוראות נרשמת כך (traits-api):
 *   "הוראות נייר: מידה מיוחדת: ישן ← חדש · מידה סכין: — ← חדש"
 * ותוספת אחרי הייצור (lookup): "תוספת רטרואקטיבית (לא הוזן בייצור): לכה = מבריק · הדפסה".
 * משמש לשחזור פקע שהמאפיינים שלה נדרסו (legacy/open-fix.server.ts). "—" = שדה ריק.
 */
import { centerName } from "@/lib/mes/catalog";
import type { TraitFieldMap } from "@/lib/mes/traits";

export type TraitMove = { centerId: string; values: Record<string, string> };

const RETRO = /^תוספת רטרואקטיבית \(לא הוזן בייצור\): (.+?) = (.*) · ([^·]+)$/s;

export function traitMoveValues(summary: string, map: TraitFieldMap): TraitMove | null {
  const retro = RETRO.exec(summary);
  if (retro) {
    const centerId = Object.keys(map).find((id) => centerName(id) === retro[3]!.trim());
    const field = centerId ? (map[centerId] ?? []).find((f) => f.label === retro[1]) : undefined;
    return centerId && field ? { centerId, values: { [field.key]: retro[2]!.trim() } } : null;
  }
  const centerId = Object.keys(map).find((id) => summary.startsWith(`הוראות ${centerName(id)}: `));
  if (!centerId) return null;
  // שם ארוך קודם, שלא ייתפס שם קצר שהוא תחילתו
  const fields = [...(map[centerId] ?? [])].sort((a, b) => b.label.length - a.label.length);
  const found: { key: string; text: string }[] = [];
  for (const part of summary.slice(`הוראות ${centerName(centerId)}: `.length).split(" · ")) {
    const field = fields.find((f) => part.startsWith(`${f.label}: `));
    if (field) found.push({ key: field.key, text: part.slice(field.label.length + 2) });
    // ערך שיש בו " · " — המשך של השדה הקודם
    else if (found.length) found[found.length - 1]!.text += ` · ${part}`;
  }
  const values: Record<string, string> = {};
  for (const { key, text } of found) {
    const at = text.lastIndexOf(" ← ");
    // נקטע (הרישום מוגבל ל־900 תווים) — אין ערך חדש בטוח
    if (at < 0) continue;
    const value = text.slice(at + 3).trim();
    values[key] = value === "—" ? "" : value;
  }
  return Object.keys(values).length ? { centerId, values } : null;
}
