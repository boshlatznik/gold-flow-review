/**
 * הוספת כמות בתחנה (בעלים 15.11, 1003393/1 בהצמדה: "בפועל היה עוד משטח אבל הכמות הסתיימה והפקע נסגרה", ואחרי ההמלצה: "כן, לבנות").
 * פקע שהמשטחים שלה הורידו את היתרה ל־0 נסגרת בתחנה, ואז אי אפשר לדווח עוד משטח גם כשהוא עומד ברצפה. כאן מנהל פותח בה כמות
 * באותה תחנה, והעובד מדווח משטח כרגיל.
 *
 * מתי אפשר (addTarget): היתרה 0, אין שלב פעיל, ואין תוויות מיכל בתחנה; השלב האחרון שבוצע הוא תחנה מייצרת שיצאו ממנה משטחים,
 * וכל מה שאחריו עוד ממתין (שום דבר לא זז הלאה). לא בקומבינציה. כלל הדיווח מעל היתרה (rules/over-report): עד התאריך מנהל בכל תחנה,
 * אחריו רק בתחנה הראשונה של הפקע (לא בתת־פקע של משטח).
 * כמה: עד מה שכבר יצא מהתחנה במשטחים — שמירה מטעות הקלדה. סיבה חובה.
 * נרשמת תנועת "דיווח כמות" עם צילום המצב, וביטול שלה מחזיר ל־0 וסגורה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { withTransaction, type Sql } from "@/lib/db";
import { MesError, num, obj, requireMember, settle, str, type Result } from "./core";
import { captureSnap, writeMovement } from "./movements";
import { canApproveOver } from "@/lib/mes/rules/roles";
import { firstProducingStep, NOT_PRODUCING } from "@/lib/mes/rules/first-station";
import { centerName } from "@/lib/mes/catalog";

export type AddTarget = { stepId: string; centerId: string; max: number };

/** התחנה שאפשר לפתוח בה כמות, או למה לא */
export async function addTarget(sql: Sql, plantId: string, woId: string): Promise<{ ok: true; target: AddTarget } | { ok: false; why: string }> {
  const wo = (
    await sql<{ status: string; qty: number; boxed_here: number }>`
      select status, qty, boxed_here from work_orders where id = ${woId} and plant_id = ${plantId}
    `
  )[0];
  if (!wo) return { ok: false, why: "הפקע לא נמצאה" };
  if (wo.status !== "released" && wo.status !== "done") return { ok: false, why: "הפקע לא ברצפה" };
  if (Number(wo.qty) !== 0 || Number(wo.boxed_here) !== 0) return { ok: false, why: "יש עוד כמות בתחנה: מדווחים עליה משטח" };
  const steps = (await sql<{ id: string; seq: number; center_id: string; status: string }>`
    select id, seq, center_id, status from route_steps where work_order_id = ${woId} order by seq
  `).map((s) => ({ id: s.id, seq: Number(s.seq), centerId: s.center_id, status: s.status }));
  if (steps.some((s) => s.status === "active")) return { ok: false, why: "הפקע פעילה בתחנה" };
  const last = [...steps].reverse().find((s) => s.status === "done");
  if (!last) return { ok: false, why: "אין תחנה שבוצעה" };
  if (steps.some((s) => s.seq > last.seq && s.status !== "pending")) return { ok: false, why: "הפקע כבר המשיכה לתחנה הבאה" };
  if (NOT_PRODUCING.includes(last.centerId)) return { ok: false, why: `${centerName(last.centerId)} לא מייצרת כמות` };
  const combo = (await sql<{ n: number }>`select count(*)::int as n from wo_parts where parent_wo_id = ${woId}`)[0];
  if (Number(combo?.n) > 0) return { ok: false, why: "בקומבינציה לא מוסיפים כמות כך" };
  const out = (
    await sql<{ n: number; q: number }>`
      select count(*)::int as n, coalesce(sum(coalesce(own_qty, qty)), 0)::int as q from pallets
      where source_wo_id = ${woId} and plant_id = ${plantId} and from_center = ${last.centerId} and kind = 'split'
    `
  )[0];
  if (!Number(out?.n)) return { ok: false, why: `לא יצאו משטחים מ${centerName(last.centerId)}` };
  const isChild = (await sql<{ n: number }>`
    select ((select count(*) from pallets where dest_wo_id = ${woId}) + (select count(*) from wo_parts where child_wo_id = ${woId}))::int as n
  `)[0];
  if (firstProducingStep(steps)?.id !== last.id || Number(isChild?.n) > 0) {
    return { ok: false, why: "מעל היתרה מדווחים רק בתחנה הראשונה של הפקע" };
  }
  return { ok: true, target: { stepId: last.id, centerId: last.centerId, max: Number(out!.q) } };
}

export const addStationQty = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), qty: Math.round(num(o.qty)), reason: str(o.reason, 300).trim() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ qty: number; centerId: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!canApproveOver(member)) throw new MesError("הוספת כמות בתחנה שמורה למנהל");
      if (!(data.qty > 0)) throw new MesError("כמה להוסיף?");
      if (data.reason.length < 3) throw new MesError("חובה לכתוב סיבה");
      return withTransaction(async (sql) => {
        // נעילה: שני מנהלים לא מוסיפים יחד
        await sql`select id from work_orders where id = ${data.woId} and plant_id = ${member.plantId} for update`;
        const res = await addTarget(sql, member.plantId, data.woId);
        if (!res.ok) throw new MesError(res.why);
        const { target } = res;
        if (data.qty > target.max) {
          throw new MesError(`אפשר להוסיף עד ${target.max.toLocaleString("he-IL")} (מה שכבר יצא מ${centerName(target.centerId)} במשטחים)`);
        }
        const snap = await captureSnap(member.plantId, data.woId, sql);
        snap.qty = 0;
        snap.grossQty = 0;
        await sql`update route_steps set status = 'active' where id = ${target.stepId} and work_order_id = ${data.woId}`;
        await sql`update work_orders set qty = ${data.qty}, gross_qty = ${data.qty}, status = 'released' where id = ${data.woId}`;
        await writeMovement(
          member.plantId,
          data.woId,
          context.userId,
          "qty",
          `הוספת כמות בתחנה: +${data.qty.toLocaleString("he-IL")} ב${centerName(target.centerId)} · יתרה 0 → ${data.qty.toLocaleString("he-IL")} · סיבה: ${data.reason} · ${member.displayName}`.slice(0, 400),
          snap,
          sql,
        );
        return { qty: data.qty, centerId: target.centerId };
      });
    });
  });
