/**
 * כתובת המשלוח בתעודה שכבר הונפקה (CTO 26.11, אישור הבעלים 10:30; P00005/26 יצאה לכרמיאל במקום למצרים).
 * הכתובת היא תמונת מצב בתעודה (deliveries.ship_address / ship_contact / ship_phone / ship_info): כרטיס הלקוח שהשתנה לא משנה אותה.
 * כאן משנים רק אותה, רק לתעודה הזו, עם רישום בהיסטוריה. כמות, מחיר, תאריך ומספר המסמך לא זזים, ושום דבר לא נשלח שוב לחשבשבת.
 * אחרי שינוי, ההדפסה הבאה היא "מקור מתוקן" פעם אחת, ואחריה העתקים.
 */
import { cleanAddress } from "./delivery-pack";

/** הפעולה בהיסטוריית התעודה (delivery_events.action) */
export const SHIP_TO_EVENT = "ship_to";

export type ShipTo = { address: string; contact: string; phone: string; info: string };

/** מה שהטופס שלח, ניקוי כמו בטיוטה: כתובת עד 6 שורות ו־200 תווים, השאר שורה אחת */
export function cleanShipTo(raw: { address?: unknown; contact?: unknown; phone?: unknown; info?: unknown }): ShipTo {
  const line = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");
  return {
    address: cleanAddress(raw.address),
    contact: line(raw.contact, 120),
    phone: line(raw.phone, 40).replace(/[^0-9+\-\s()]/g, "").trim(),
    info: line(raw.info, 300),
  };
}

/** למה אי אפשר לשנות כאן. "" = אפשר. טיוטה נערכת בפרטי הטיוטה; מבוטלת וחיוב בלי תעודה — לא */
export function shipToEditProblem(doc: { status: string; kind: string }): string {
  if (doc.kind && doc.kind !== "note") return "זה לא תעודת משלוח";
  if (doc.status === "draft") return "בטיוטה משנים את הכתובת בפרטי הטיוטה";
  if (doc.status === "cancelled") return "התעודה מבוטלת";
  if (doc.status !== "issued" && doc.status !== "shipped") return "אפשר לשנות כתובת רק בתעודה שהונפקה";
  return "";
}

const sameShipTo = (a: ShipTo, b: ShipTo) => a.address === b.address && a.contact === b.contact && a.phone === b.phone && a.info === b.info;

/** שורת ההיסטוריה: לפני ← אחרי, כל שורה של הכתובת מופרדת ב־" / ". null = לא השתנה כלום */
export function shipToChangeText(before: ShipTo, after: ShipTo): string | null {
  if (sameShipTo(before, after)) return null;
  const text = (s: ShipTo) => [s.address.split("\n").join(" / "), s.contact && `Att: ${s.contact}`, s.phone, s.info].filter(Boolean).join(" · ") || "—";
  return `כתובת המשלוח שונתה. לפני: ${text(before)} | אחרי: ${text(after)}`;
}

/** התווית על הדף: אחרי שינוי כתובת, המקור הראשון הוא "מקור מתוקן" (באנגלית ORIGINAL (REISSUED)) */
export function markLabel(mark: "מקור" | "העתק" | "טיוטה", reissued: boolean): string {
  return mark === "מקור" && reissued ? "מקור מתוקן" : mark;
}

export function englishMarkLabel(mark: "מקור" | "העתק" | "טיוטה", reissued: boolean): string {
  if (mark === "מקור") return reissued ? "ORIGINAL (REISSUED)" : "ORIGINAL";
  return mark === "טיוטה" ? "DRAFT" : "COPY";
}
