/**
 * LOGIX שלב 1 (audit/LOGIX-plan-for-GPT.md, צעד ב): דוח השריון בסידור משלוחים. קריאה בלבד, מאחורי המתג logix.report (כבוי כברירת
 * מחדל; הבעלים מדליק בניהול ← מודולים). ההחלטה על כפילות נשמרת בתור בלבד: במצב צל היא לא משנה שום שיבוץ.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import type { ReserveCompare, ReserveReport } from "@/lib/mes/pallet-reserve-report.server";
import { MesError, obj, requireManager, requireMember, requireRole, settle, str, type Result } from "./core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const deliveryActionsServer = () => import("@/lib/mes/delivery-actions.server");

export type { ReserveCompare, ReserveReport };

async function requireReport(sql: Sql, plantId: string) {
  const { switchOn } = await import("@/lib/mes/pallet-reserve.server");
  if (!(await switchOn(sql, plantId, "logix.report"))) throw new MesError("דוח השריון כבוי במפעל. הבעלים מדליק אותו בניהול ← מודולים");
}

export const reserveReportView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ReserveReport>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      await requireReport(sql, member.plantId);
      return (await import("@/lib/mes/pallet-reserve-report.server")).reserveReport(sql, member.plantId);
    }),
  );

export const reserveCompareView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ReserveCompare>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      await requireReport(sql, member.plantId);
      return (await import("@/lib/mes/pallet-reserve-report.server")).reserveCompare(sql, member.plantId);
    }),
  );

/** החלטת אדם על כפילות (אדמיניסטרציה ובעלים). נשמרת עם מי ומתי; לא נוגעת בשיבוצים */
export const decideDuplicate = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), decision: str(o.decision, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<true>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (data.decision.trim().length < 2) throw new MesError("כותבים מה הוחלט");
      const sql = await getSql();
      await requireReport(sql, member.plantId);
      const r = await sql`
        update duplicate_review set decided_at = now(), decided_by = ${member.displayName}, decision = ${data.decision.trim()}
        where id = ${data.id} and plant_id = ${member.plantId} and decided_at is null returning id
      `;
      if (!r[0]) throw new MesError("כבר הוחלט על השורה הזו, או שהיא לא נמצאה");
      await (await deliveryActionsServer()).logUserAction(sql, member, "decideDuplicate", data);
      return true as const;
    }),
  );
