/**
 * שקע למודול הרכש (src/modules/registry.ts): הטיק של דרישות הרכש מה־cron (routes/api/control/$.ts).
 * כל טיק של משיכת המייל (רק כשהיא רצה, בשעות העבודה): דרישה שממתינה לאישור ייצור ועבר הזמן שלה — עוברת למשרד ונכנסת לטיוטה.
 * בלילה: החישוב המלא של החוסרים בח״צ לכל המפעל (גם ביטול דרישה של פקע שכבר לא צריכה). מפעל שהמודול כבוי בו — מדולג. לא זורק.
 */
import { getSql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";

export async function purchaseReqTick(plantIds: string[], full: boolean, now = new Date()): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  try {
    const sql = await getSql();
    for (const id of plantIds) {
      try {
        if (!(await plantHasModule(id, "purchasing", sql))) continue;
        const { reqTickPlant } = await import("@/modules/purchasing/server/requisitions.server");
        const r = await reqTickPlant(sql, id, full, now);
        if (r.escalated || r.raise?.raised || r.raise?.cancelled) out[id] = JSON.stringify(r);
      } catch (e) {
        out[id] = `error: ${e instanceof Error ? e.message : String(e)}`;
      }
    }
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e);
  }
  return out;
}
