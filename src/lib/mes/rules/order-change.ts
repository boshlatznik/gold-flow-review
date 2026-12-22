/**
 * שינוי הזמנה שנפתחה (משתמש, 15.10.2026) — הכללים, כמו במערכות ERP (SAP VA02, IFS, Infor):
 * • שורה בלי המשך (לא נפתחה לה פקע, או טיוטת פקע שלא אוחדה ולא נשלח ממנה דבר) — נמחקת.
 * • שורה שיש לה המשך (פקע ברצפה / מוחזקת, איחוד, משלוח) — לא נמחקת: מבוטלת עם סיבה ונשארת בהזמנה (מסומנת),
 *   ומנהל הייצור מקבל משימה להחליט מה עם הפקע. פקע שהסתיימה — לא מבטלים.
 * • כל שמירה עם שינוי = עדכון ממוספר (1, 2, 3…) ביומן השינויים: מה השתנה (ישן → חדש), מי, מתי ולמה.
 *
 * כאן רק החישוב (בלי מסד): מה אפשר לעשות בשורה, ורשימת השינויים בטקסט.
 */
import { heDate, heNum } from "@/lib/mes/catalog";

export type LineAction = "keep" | "delete" | "cancel" | "restore";

/** מצב השורה מבחינת ההמשך שלה */
export type LineFollow = { woStatus: string; combined: boolean; shipped: boolean; cancelled: boolean; /** שורת חומר עזר */ aux?: boolean; /** חומר עזר שכבר חויב בתעודה */ charged?: boolean };

/** אפשר למחוק (בלי עקבות חוץ מהיומן): אין פקע, או טיוטת פקע בלי איחוד ובלי משלוח */
export function canDelete(f: LineFollow): boolean {
  return !f.cancelled && !f.charged && (!f.woStatus || f.woStatus === "draft") && !f.combined && !f.shipped;
}

/** אפשר לבטל עם סיבה: יש המשך, והפקע לא הסתיימה. חומר עזר שלא חויב תמיד: הזמנה שכולה חומר עזר בוטלה כך, והשורה נשארת בהזמנה */
export function canCancel(f: LineFollow): boolean {
  if (f.aux) return !f.cancelled && !f.charged;
  return !f.cancelled && !f.charged && !canDelete(f) && f.woStatus !== "done";
}

/** למה אי אפשר להסיר את השורה (ריק = אפשר — למחוק או לבטל) */
export function removeBlock(f: LineFollow): string {
  if (f.cancelled) return "השורה כבר בוטלה";
  if (f.charged) return "כבר חויבה בתעודה: מבטלים קודם את התעודה";
  if (f.woStatus === "done") return "הפקע כבר הסתיימה — אי אפשר לבטל את השורה";
  return "";
}

export type HeadFields = { orderNo: string; contact: string; phone: string; email: string; address: string; city: string };
export type LineFields = { jobNo: string; itemCode: string; description: string; details?: string; qty: number; unitPrice: string };

const HEAD_LABEL: Record<keyof HeadFields, string> = {
  orderNo: "הזמנת לקוח",
  contact: "איש קשר",
  phone: "טלפון",
  email: "מייל",
  address: "כתובת",
  city: "עיר",
};

const shown = (v: string) => v.trim() || "—";

/** שינויי הכותרת: "איש קשר: שמוליק → דנה" */
export function headChanges(before: HeadFields, after: HeadFields): string[] {
  return (Object.keys(HEAD_LABEL) as (keyof HeadFields)[]).filter((k) => before[k].trim() !== after[k].trim()).map((k) => `${HEAD_LABEL[k]}: ${shown(before[k])} → ${shown(after[k])}`);
}

/** שינויי שורה: "245454 · כמות: 20,000 → 25,000" */
export function lineChanges(before: LineFields, after: LineFields): string[] {
  const out: string[] = [];
  const at = (what: string, a: string, b: string) => out.push(`${before.jobNo} · ${what}: ${shown(a)} → ${shown(b)}`);
  if (before.itemCode.trim() !== after.itemCode.trim()) at("מק״ט", before.itemCode, after.itemCode);
  if (before.description.trim() !== after.description.trim()) at("תיאור", before.description, after.description);
  if ((before.details ?? "").trim() !== (after.details ?? "").trim()) at("פרטים", before.details ?? "", after.details ?? "");
  if (before.qty !== after.qty) at("כמות", heNum(before.qty), heNum(after.qty));
  if (before.unitPrice.trim() !== after.unitPrice.trim()) at("מחיר", before.unitPrice, after.unitPrice);
  return out;
}

/** "נוספה שורה 245460 · MY1 קופסה · 5,000 · אספקה 01.12.2026" */
export function addedText(l: LineFields & { due: string }): string {
  return `נוספה שורה ${l.jobNo} · ${[l.itemCode, l.description, l.details].filter(Boolean).join(" ")} · ${heNum(l.qty)}${l.due ? ` · אספקה ${heDate(l.due)}` : ""}`;
}

export function removedText(l: LineFields, action: "delete" | "cancel" | "restore", reason = ""): string {
  const what = `${l.jobNo} · ${[l.itemCode, l.description].filter(Boolean).join(" ")} · ${heNum(l.qty)}`;
  if (action === "delete") return `נמחקה שורה ${what}`;
  if (action === "restore") return `שורה הוחזרה ${what}`;
  return `בוטלה שורה ${what}${reason ? ` — ${reason}` : ""}`;
}
