/**
 * שקע למודול "עבודה אצל ספקים" (ext_po, src/modules/registry.ts — הליבה לא מייבאת מודול חוץ משקעים מתועדים).
 * הזמנת עבודה אחת לכל פקע וספק (הבעלים 9.12.2026). כשהמודול דולק במפעל:
 *   extJobOn       → האם ההזמנה לפי פקע פעילה במפעל (ואז השורה לכל יעד בטיוטת הספק של רכש חלק 7 לא נפתחת — אותה עבודה פעמיים)
 *   extJobSync     → אחרי שחרור / מעבר שלב / ניתוב / שינוי מאפיינים: ההזמנות של הפקע לספקים כמו שהן צריכות להיות. לא זורק
 *   extJobMachine  → הספק שנבחר לשלב (לפקע, אחרת הקבוע) והמכונה שלו — לניתוב האוטומטי ב־ensureExtRoutes
 * מודול כבוי במפעל = כאילו לא קיים: false / כלום / null, והמודול לא נטען בכלל.
 */
import { getSql, type Sql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";

export async function extJobOn(sql: Sql, plantId: string): Promise<boolean> {
  return plantHasModule(plantId, "ext_po", sql);
}

export async function extJobSync(plantId: string, woIds: string | string[], db?: Sql): Promise<void> {
  const ids = (Array.isArray(woIds) ? woIds : [woIds]).filter(Boolean);
  if (!ids.length) return;
  try {
    const sql = db ?? (await getSql());
    if (!(await extJobOn(sql, plantId))) return;
    const { syncJobs } = await import("@/modules/ext_po/server/job-po.server");
    await syncJobs(sql, plantId, ids);
  } catch (e) {
    console.error("[ext-job-hook]", e instanceof Error ? e.message : e);
  }
}

export async function extJobMachine(sql: Sql, plantId: string, woId: string, centerId: string) {
  if (!(await extJobOn(sql, plantId))) return null;
  const { chosenMachine } = await import("@/modules/ext_po/server/job-po.server");
  return chosenMachine(sql, plantId, woId, centerId);
}
