/**
 * שקע למודול הרכש (src/modules/registry.ts — הליבה לא מייבאת מודול חוץ משקעים מתועדים).
 * פקע עברה לשלב הבא (סיום בתחנה, שחרור, מעבר מקדם דפוס): אם המודול דולק במפעל והשלב הפעיל שלה של ספק חיצוני —
 * מודול הרכש פותח / ממשיך טיוטת הזמנה לקבלן המשנה (חלק 7), ושלב נייר שהסתיים מוציא את הגיליונות ממלאי הנייר. נקרא אחרי שהמעבר נשמר (מחוץ לטרנזקציה), ולא זורק:
 * תקלה כאן לא עוצרת עבודה ברצפה.
 */
import { getSql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";

export async function afterStepMove(plantId: string, woIds: string | string[]): Promise<void> {
  const ids = (Array.isArray(woIds) ? woIds : [woIds]).filter(Boolean);
  if (!ids.length) return;
  try {
    const sql = await getSql();
    // ספק חיצוני (P1): פקע שהשלב הפעיל שלה בשלב outsource מקבלת ניתוב "ממתין לניתוב". ליבה — לא תלוי במודול הרכש
    try {
      const { ensureExtRoutes } = await import("@/lib/mes/api/ext-route");
      await ensureExtRoutes(sql, plantId, ids);
    } catch (e) {
      console.error("[ext-route-hook]", e instanceof Error ? e.message : e);
    }
    // עבודה אצל ספקים (ext_po): הזמנת עבודה אחת לפקע וספק. דולק — היא במקום השורה לכל פקע בטיוטת הספק של רכש חלק 7
    const { extJobOn, extJobSync } = await import("@/lib/mes/ext-job-hook");
    const jobPo = await extJobOn(sql, plantId);
    if (jobPo) await extJobSync(plantId, ids, sql);
    if (!(await plantHasModule(plantId, "purchasing", sql))) return;
    const { subcontractDraft } = await import("@/modules/purchasing/server/subcontract.server");
    if (!jobPo) for (const id of ids) await subcontractDraft(sql, plantId, id);
    // מלאי הנייר (30.11): שלב הנייר של הפקע הסתיים → הגיליונות שלה יוצאים מהמלאי, פעם אחת לפקע
    try {
      const { issueForJobs } = await import("@/modules/purchasing/server/paper.server");
      await issueForJobs(sql, plantId, ids);
    } catch (e) {
      console.error("[paper-issue-hook]", e instanceof Error ? e.message : e);
    }
    // PURCHASING-V2: חוסר בח״צ להצמדה → דרישה (ולטיוטה כשיש ספק מועדף ומחיר), והצמדה שהסתיימה מוציאה ממלאי הח״צ
    try {
      const { raiseRequisitions, issueBoardForJobs } = await import("@/modules/purchasing/server/requisitions.server");
      await issueBoardForJobs(sql, plantId, ids);
      await raiseRequisitions(sql, plantId, ids);
    } catch (e) {
      console.error("[purchase-req-hook]", e instanceof Error ? e.message : e);
    }
  } catch (e) {
    console.error("[subcontract-hook]", e instanceof Error ? e.message : e);
  }
}
