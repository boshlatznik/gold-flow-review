/**
 * שקע למודול הרכש בניתוב לספק חיצוני (src/modules/registry.ts — הליבה לא מייבאת מודול חוץ משקעים מתועדים).
 * הניתוב לספק (ext-route, ext-shipments) הוא ליבה ועובד בלי רכש. כשהמודול דולק במפעל, הוא מוסיף:
 *   extPoStates          → מצב הזמנות הרכש של היעדים (מספר, סטטוס, חשבשבת) לטבלת הניתוב
 *   extSubcontract       → המודול עצמו, לפתיחה ולשחרור של שורות בטיוטת קבלן המשנה אחרי ניתוב (null = כבוי)
 *   extPoNumber          → "26/R…" לתווית העצירה בסידור המשאית ("" = טיוטה)
 * מודול כבוי במפעל = כאילו לא קיים: תשובה ריקה, והמודול לא נטען בכלל.
 */
import type { Sql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";

export type ExtPoState = { orderId: string; number: string; status: string; hashState: string };

export async function extPoStates(sql: Sql, plantId: string, poIds: string[]): Promise<Map<string, ExtPoState>> {
  if (!poIds.length || !(await plantHasModule(plantId, "purchasing", sql))) return new Map();
  const { poStates } = await import("@/modules/purchasing/server/subcontract.server");
  return poStates(sql, plantId, poIds);
}

export async function extSubcontract(sql: Sql, plantId: string): Promise<Pick<typeof import("@/modules/purchasing/server/subcontract.server"), "releaseSubcontractLine" | "subcontractLineFor" | "subcontractQtyChanged"> | null> {
  if (!(await plantHasModule(plantId, "purchasing", sql))) return null;
  return import("@/modules/purchasing/server/subcontract.server");
}

/** מספר ההזמנה כפי שהוא נכתב לספק ("" = טיוטה, עוד בלי מספר). null = המודול כבוי, או שאין הזמנה כזו במפעל */
export async function extPoNumber(sql: Sql, plantId: string, poId: string): Promise<{ text: string } | null> {
  if (!(await plantHasModule(plantId, "purchasing", sql))) return null;
  const po = (await sql<{ number: number | string | null }>`select number from purchase_orders where id = ${poId} and plant_id = ${plantId}`)[0];
  if (!po) return null;
  if (po.number === null) return { text: "" };
  const { poNumberText } = await import("@/modules/purchasing/rules/order");
  return { text: poNumberText(Number(po.number)) };
}
