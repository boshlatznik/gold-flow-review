/**
 * שקע למודול הרכש בקליטה האוטומטית לחשבשבת (src/modules/registry.ts — הליבה לא מייבאת מודול חוץ משקעים מתועדים).
 * בעלים 20.11.2026: "כן, לבנות" — הזמנת רכש שאושרה נקלטת בחשבשבת דרך הסוכן, כמו תעודות המשלוח (hash-sync.ps1).
 *   pending   → גם orders: ההזמנות בתור (מודול כבוי — רשימה ריקה; תקלה במודול לא עוצרת את התעודות)
 *   po-files  → הקבצים להזמנות (מודול הרכש: server/hash-send.server.ts). במצב live רק להזמנות שמספרן ברשימה importOrders שהסוכן שולח
 *   po-report → מה נוצר בחשבשבת
 * מודול כבוי במפעל = כאילו לא קיים: אין הזמנות, והפעולות עונות ריק.
 */
import type { Sql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";

const purchasingOn = (sql: Sql, plantId: string) => plantHasModule(plantId, "purchasing", sql);

export async function pendingPurchaseOrders(sql: Sql, plantId: string): Promise<unknown[]> {
  try {
    if (!(await purchasingOn(sql, plantId))) return [];
    const { pendingOrders } = await import("@/modules/purchasing/server/hash-send.server");
    return await pendingOrders(sql, plantId);
  } catch (e) {
    console.error("[purchase-hash-hook]", e instanceof Error ? e.message : e);
    return [];
  }
}

/** מספרי ההזמנות שהותרו לקליטה: רק רשימה של מספרים. true / false / טקסט / ריק — אין */
export function allowedOrderNumbers(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((x) => String(x ?? "").trim()).filter((x) => /^\d{1,12}$/.test(x)))];
}

export async function purchaseHashAction(sql: Sql, plantId: string, mode: string, action: "po-files" | "po-report", input: Record<string, unknown>): Promise<unknown> {
  if (!(await purchasingOn(sql, plantId))) return { mode, off: true, orders: [], failed: [], imported: 0 };
  const send = await import("@/modules/purchasing/server/hash-send.server");
  // הזמנות רכש לא נקלטות בחשבשבת אוטומטית (CTO 23.11.2026): במצב live נמסרים קבצים רק להזמנות שהותרו במפורש, אחת אחת, לפי המספר שלהן —
  // הרשימה importOrders בקובץ ההגדרות של השרת (למשל [26200001]; הבעלים אישר הזמנה אחת). false, true, ריק או חסר = כבוי: אין קבצים, שום הזמנה לא
  // מסומנת "נשלחה", והיא נשארת בתור — גם לסוכן ישן שמבקש. dry ו־po-report לא משתנים
  if (action === "po-files" && mode === "live") {
    const held = { mode, held: true, batch: "", orders: [], failed: [] };
    const allowed = allowedOrderNumbers(input.importOrders);
    if (!allowed.length) return held;
    const waiting = (await send.pendingOrders(sql, plantId)).filter((o) => allowed.includes(String(o.number)));
    const asked = Array.isArray(input.ids) ? input.ids.map(String) : [];
    const ids = waiting.map((o) => o.id).filter((id) => !asked.length || asked.includes(id));
    if (!ids.length) return held;
    return send.buildOrderFiles(plantId, mode, { ...(input as Parameters<typeof send.buildOrderFiles>[2]), ids });
  }
  if (action === "po-files") return send.buildOrderFiles(plantId, mode, input as Parameters<typeof send.buildOrderFiles>[2]);
  return send.applyOrderReport(plantId, mode, input as Parameters<typeof send.applyOrderReport>[2]);
}
