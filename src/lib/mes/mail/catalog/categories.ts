/**
 * קטלוג הדואר (בעלים 18.11.2026): כל מייל נקלט פעם אחת, מנוע כללים אחד קובע מה הוא, וכל חלק במערכת מקבל רק את הסוגים שלו
 * יחד עם מה שכבר חולץ מהמייל — בלי לקרוא שוב את המייל עצמו.
 *
 * כאן רק הרשימות: סוגי המיילים, ומי מקבל כל סוג. טהור (גם לדפדפן וגם לבדיקות).
 * המנוע: engine.ts · השמירה והמנויים: catalog.server.ts.
 */
import type { ModuleId } from "@/modules/registry";

export const MAIL_CATEGORIES = [
  /** הזמנה של לקוח */
  "customer_order",
  /** עדכון / ביטול של הזמנה שכבר קיימת */
  "order_update",
  /** הזמנת רכש שלנו לספק (גם צילום של הזמנה לספק) */
  "supplier_po",
  /** אישור הזמנה של ספק */
  "supplier_confirmation",
  /** גרפיקה / קדם דפוס: קבצי גרפיקה, אישור גרפיקה, הגהה */
  "graphics",
  /** שרשור עם ספק מבלטים */
  "die",
  /** חשבונית */
  "invoice",
  /** תעודת משלוח / Packing List */
  "delivery_note",
  /** הצעת מחיר / מחירון של ספק */
  "quote",
  /** הצעת מחיר ללקוח: הצעה שיצאה מאיתנו וטרם אושרה, או בקשה של לקוח להצעה */
  "customer_quote",
  /** דוח הזמנות פתוחות / בירור סטטוס */
  "open_orders_report",
  /** דואר מערכת (Google, התראות) */
  "system",
  /** כל השאר */
  "other",
] as const;
export type MailCategory = (typeof MAIL_CATEGORIES)[number];

export const isMailCategory = (v: unknown): v is MailCategory => typeof v === "string" && (MAIL_CATEGORIES as readonly string[]).includes(v);

export const CATEGORY_LABEL: Record<MailCategory, { he: string; en: string }> = {
  customer_order: { he: "הזמנת לקוח", en: "Customer order" },
  order_update: { he: "עדכון / ביטול הזמנה", en: "Order update / cancel" },
  supplier_po: { he: "הזמנת רכש שלנו לספק", en: "Our purchase order" },
  supplier_confirmation: { he: "אישור הזמנה מספק", en: "Supplier confirmation" },
  graphics: { he: "גרפיקה / קדם דפוס", en: "Graphics / prepress" },
  die: { he: "ספק מבלטים", en: "Die supplier" },
  invoice: { he: "חשבונית", en: "Invoice" },
  delivery_note: { he: "תעודת משלוח / PKL", en: "Delivery note / PKL" },
  quote: { he: "הצעת מחיר / מחירון", en: "Quote / price list" },
  customer_quote: { he: "הצעת מחיר ללקוח", en: "Customer quote" },
  open_orders_report: { he: "דוח הזמנות פתוחות", en: "Open-orders report" },
  system: { he: "דואר מערכת", en: "System mail" },
  other: { he: "אחר", en: "Other" },
};

/** מי מקבל מיילים מהקטלוג. core — חלק מהליבה; module — מודול שנמכר בנפרד, ומקבל רק כשהוא דולק במפעל */
export const MAIL_CONSUMERS = ["order_intake", "purchasing", "prepress", "quotes", "accounting", "logistics"] as const;
export type MailConsumer = (typeof MAIL_CONSUMERS)[number];

export const CONSUMER_DEF: Record<MailConsumer, { name: { he: string; en: string }; categories: MailCategory[]; module?: ModuleId }> = {
  order_intake: { name: { he: "קליטת הזמנות", en: "Order intake" }, categories: ["customer_order", "order_update", "open_orders_report"] },
  purchasing: { name: { he: "רכש", en: "Purchasing" }, categories: ["supplier_po", "supplier_confirmation", "quote"], module: "purchasing" },
  prepress: { name: { he: "קדם דפוס", en: "Prepress" }, categories: ["graphics", "die"] },
  quotes: { name: { he: "הצעות מחיר", en: "Quotes" }, categories: ["customer_quote"] },
  accounting: { name: { he: "הנהלת חשבונות", en: "Accounting" }, categories: ["invoice"] },
  logistics: { name: { he: "לוגיסטיקה", en: "Logistics" }, categories: ["delivery_note"] },
};

/** מי מנוי על הסוג הזה */
export function consumersOf(category: MailCategory): MailConsumer[] {
  return MAIL_CONSUMERS.filter((c) => CONSUMER_DEF[c].categories.includes(category));
}
