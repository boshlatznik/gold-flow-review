/**
 * תאריכי האספקה של הזמנה שנקראה ממסמך (קובץ או מייל), ברמת ההזמנה כולה. בעלים D1 (18.11.2026): התאריך מהמסמך לכל שורה,
 * ורק בלי תאריך — פתיחה + 20 ימי עבודה. כאן שני המקרים שבהם "התאריך מהמסמך" אינו תאריך אספקה שאפשר לפתוח איתו:
 *
 * • תאריך שכבר עבר (לקוח א: "תא' אספקה 31/12/25" בראש כל הזמנה; 660391 נפתחה ב־10.11 עם שורות ל־4–9.11) —
 *   הטופס מקבל פתיחה + 20 ימי עבודה (documentDue), ההזמנה מקבלת הערה, והתאריך שבמסמך נשאר ב"תאריך אספקה מבוקש".
 * • תאריך אספקה בראש המסמך ששווה לתאריך המסמך עצמו — זה תאריך ההזמנה שנקרא כתאריך אספקה (26/00066, 26/00104:
 *   "תאריך אספקה מבוקש" יצא יום ההזמנה). הוא לא תאריך אספקה; במקומו התאריך של השורה הראשונה שיש לה תאריך משלה, אחרת ריק.
 *
 * לא עושה: לא ניגש למסד ולא משנה שורות. הטופס מחשב את התאריכים בעצמו ביום שבו ההזמנה נפתחת (order.tsx applyPulled) —
 * מייל שנקרא ב־10.11 ואושר ב־17.11 נבדק מול ה־17.11.
 */
import type { PulledOrder } from "@/lib/mes/po-read";
import { documentDue, israelToday, PAST_DUE_NOTE } from "./business-days";
import { fmtDate } from "./dates";

type Dated = Pick<PulledOrder, "dueDate" | "openedOn"> & { lines: { due: string }[] };

/** תאריך האספקה שבראש המסמך. תאריך ששווה לתאריך המסמך עצמו אינו תאריך אספקה (ראו למעלה) */
export function headerDue(order: Dated): string {
  const due = String(order.dueDate ?? "").trim().slice(0, 10);
  const opened = String(order.openedOn ?? "").trim().slice(0, 10);
  if (!due || !opened || due !== opened) return due;
  return order.lines.map((line) => String(line.due ?? "").trim().slice(0, 10)).find((d) => d && d !== opened) ?? "";
}

/**
 * תאריכי המסמך שכבר עברו ומשפיעים על הטופס: של שורה, ושל ראש ההזמנה כששורה (או ההזמנה כולה) נשענת עליו.
 * תאריך ראש שעבר כשלכל השורות תאריך תקין משלהן — לא נספר: שום שורה לא קיבלה אותו.
 */
export function staleDocumentDates(order: Dated, today: Date = israelToday()): string[] {
  const head = headerDue(order);
  const out = new Set<string>();
  for (const line of order.lines) {
    const d = documentDue(line.due, head, today);
    if (d.stale) out.add(d.documentDate);
  }
  if (!order.lines.length) {
    const d = documentDue("", head, today);
    if (d.stale) out.add(d.documentDate);
  }
  return [...out].sort();
}

/** ההערה לבדיקה: "תאריך במסמך עבר – הוחלף: 04.11.2026, 09.11.2026 → פתיחה + 20 ימי עבודה". "" — אין תאריך שעבר */
export function staleDueNote(order: Dated, today: Date = israelToday()): string {
  const stale = staleDocumentDates(order, today);
  if (!stale.length) return "";
  return `${PAST_DUE_NOTE}: ${stale.map((d) => fmtDate(d)).join(", ")} → פתיחה + 20 ימי עבודה (${fmtDate(documentDue("", "", today).due)}). התאריך מהמסמך נשאר ב"תאריך אספקה מבוקש"`;
}

/** ההערה כשבמסמך לא נמצא תאריך אספקה, והטופס יציע פתיחה + 20 ימי עבודה (בעלים 18.11.2026: ברירת מחדל לא נכנסת בשקט) */
export const NO_DOC_DUE_NOTE = "תאריך אספקה לא נמצא במסמך";

const realDay = (value: string | null | undefined) => /^\d{4}-\d{2}-\d{2}$/.test(String(value ?? "").trim().slice(0, 10));

/**
 * "תאריך אספקה לא נמצא במסמך – הוצע יום הפתיחה + 20 ימי עבודה…": כשאין תאריך בראש המסמך, ולשורה (או לכל השורות) אין תאריך
 * משלה. חלק מהשורות — ההערה אומרת אילו. "" — לכל שורה יש תאריך מהמסמך (שלה או של ראש ההזמנה), או שאין שורות.
 */
export function noDueNote(order: Dated): string {
  if (!order.lines.length || realDay(headerDue(order))) return "";
  const missing = order.lines.map((line, i) => (realDay(line.due) ? 0 : i + 1)).filter(Boolean);
  if (!missing.length) return "";
  const which = missing.length === order.lines.length ? "" : ` לשור${missing.length === 1 ? "ה" : "ות"} ${missing.join(", ")}`;
  return `${NO_DOC_DUE_NOTE}${which} – הוצע יום הפתיחה + 20 ימי עבודה. לבדוק מול המסמך ולתקן לפני הפתיחה`;
}

/** ההזמנה עם ההערה "תאריך אספקה לא נמצא במסמך" ב־layoutNotes (פעם אחת), או בלעדיה כשיש תאריך. להזמנה מגוף המייל, שלא עוברת ב־finishPulled */
export function withNoDueNote<T extends PulledOrder>(order: T): T {
  const note = noDueNote(order);
  const have = order.layoutNotes ?? [];
  const notes = have.filter((n) => !n.startsWith(NO_DOC_DUE_NOTE));
  if (!note && notes.length === have.length) return order;
  return { ...order, layoutNotes: note ? [...notes, note] : notes };
}

/**
 * אחרי הקריאה (finishPulled): תאריך הראש נקי, וההערות על התאריך נכנסות ל־layoutNotes — תאריך שעבר והוחלף, ותאריך שלא נמצא
 * במסמך. כך הן מופיעות גם בתור האישורים (ambiguity) וגם בסיכום הקריאה במסך ההזמנה. השורות עצמן לא משתנות.
 */
export function withDocumentDates<T extends PulledOrder>(order: T, today: Date = israelToday()): T {
  const dueDate = headerDue(order);
  const said = [staleDueNote({ ...order, dueDate }, today), noDueNote({ ...order, dueDate })].filter(Boolean);
  const notes = (order.layoutNotes ?? []).filter((n) => !n.startsWith(PAST_DUE_NOTE) && !n.startsWith(NO_DOC_DUE_NOTE));
  if (dueDate === order.dueDate && !said.length && notes.length === (order.layoutNotes ?? []).length) return order;
  return { ...order, dueDate, layoutNotes: [...notes, ...said] };
}
