/**
 * פתיחת פקע מהזמנה: העתקה, צד B ואיחוד.
 *
 * • advanceOrder: פותח פקע בטיוטה להזמנה, או מעדכן טיוטה קיימת. אפשר להעתיק תהליך ומאפיינים מהצעת מחיר או מפקע קודמת.
 * • findRepeats / searchCopyJobs: איתור פקעות קודמות של אותו מק״ט, או חיפוש חופשי, כדי להעתיק מהן.
 * • copyFromQuote: מפרט ומסלול מהצעת מחיר (אותה פונקציית מסלול workRoute כמו בהפיכת הצעה להזמנה).
 * • copyExistingJob: מפרט, מאפייני תחנות, הערות ומסלול מפקע קודמת.
 * • copyIntoCombo: פקע קומבינציה (C) מועתקת מפקע רגילה או מקומבינציה אחרת. לא מפקע בן (E).
 * • syncSideB: בפקע דו צדדית נפתחת פקע צד B (מספר עם D) עם מסלול עד ההצמדה. צד B שכבר ברצפה לא מתאפס.
 * • mergeOrders: איחוד כמה הזמנות לפקע קומבינציה אחת על אותו גיליון. החלקים ממתינים (held) עד אחרי השטאנץ.
 *
 * לא עושה: לא קובע ניתוב ולא משחרר לרצפה (release.ts); גיליון מאוחד ממסך השחרור נמצא ב־sheet.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { sideBFromSource } from "./side-b-copy";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, num, obj, requireRole, requireMember, requireModule, settle, str } from "./core";
import type { Result } from "./core";
import { copyFromQuote, alignSheets, copyExistingJob, refuseSideB } from "./copy";
import { draftComboOf } from "./combo";
import { assertPlanAllows } from "./plan-limits";
import { syncSideB } from "./side-b";

// פוצל ל־copy / side-b / combo; מי שמייבא מ־open ממשיך לקבל את אותם שמות
export * from "./copy";
export * from "./side-b";
export * from "./combo";

/** פקע שנפתחה כדו צדדית — נשארת דו צדדית אחרי העתקה ממקור חד צדדי */
async function keepTwoSided(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, woId: string, orderId: string) {
  await sql`update work_orders set job_type = 'דו צדדי' where id = ${woId} and plant_id = ${plantId}`;
  await sql`update orders set job_type = 'דו צדדי' where id = ${orderId} and plant_id = ${plantId}`;
}

export const advanceOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      orderId: str(o.orderId, 80),
      qty: num(o.qty),
      gross: num(o.gross),
      jobType: str(o.jobType, 20) || "רגיל",
      linked: str(o.linked, 40),
      sourceWoId: str(o.sourceWoId, 80),
      sourceQuoteId: str(o.sourceQuoteId, 80),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin", "prepress");
      await assertPlanAllows(member.plantId, "create_work_order");
      if (!data.orderId) throw new MesError("לא נבחרה שורה");
      // העתקה מהצעת מחיר שייכת למודול הצעות המחיר (הבעלים 13.12.2026)
      if (data.sourceQuoteId) requireModule(member, "quotes");
      if (data.qty <= 0) throw new MesError("כמות בפקע חייבת להיות גדולה מאפס");
      const sql = await getSql();
      const inCombo = await draftComboOf(sql, member.plantId, data.orderId);
      if (inCombo) throw new MesError(`השורה באיחוד ${inCombo.comb_code || inCombo.wo_no}. מוציאים אותה מהאיחוד קודם, ואז פותחים אותה לבד`);
      const orders = await sql<{ id: string; job_no: string; aux: boolean; item_code: string }>`
        select id, job_no, aux, item_code from orders
        where id = ${data.orderId} and plant_id = ${member.plantId}
      `;
      const order = orders[0];
      if (!order) throw new MesError("ההזמנה לא נמצאה");
      if (order.aux) throw new MesError(`${order.item_code} הוא חומר עזר: לא נכנס לייצור, מחויב עם האספקה`);
      if (data.linked) {
        const target = (await sql<{ id: string }>`select id from work_orders where plant_id = ${member.plantId} and wo_no = ${data.linked} limit 1`)[0];
        if (target) await refuseSideB(sql, target.id, member.plantId);
      }
      const gross = data.gross > 0 ? data.gross : data.qty;
      await sql`
        update orders
        set qty_for_wo = ${data.qty}, gross_qty = ${gross}, job_type = ${data.jobType}
        where id = ${order.id}
      `;
      const drafts = await sql<{ id: string }>`
        select id from work_orders
        where order_id = ${order.id} and status = 'draft'
        limit 1
      `;
      if (drafts[0]) {
        await sql`
          update work_orders
          set qty = ${data.qty}, gross_qty = ${gross}, qty_in_sheets = false, job_type = ${data.jobType}, linked = ${data.linked}
          where id = ${drafts[0].id}
        `;
        if (data.sourceQuoteId) await copyFromQuote(sql, member.plantId, order.id, drafts[0].id, data.sourceQuoteId);
        else if (data.sourceWoId) await copyExistingJob(sql, member.plantId, order.id, drafts[0].id, data.sourceWoId);
        if (data.sourceQuoteId || data.sourceWoId) await alignSheets(sql, drafts[0].id, order.id);
        // נפתחה כדו צדדית: נשארת כך גם כשהמקור חד צדדי (ההעתקה לוקחת את הסוג של המקור)
        if (data.jobType === "דו צדדי") await keepTwoSided(sql, member.plantId, drafts[0].id, order.id);
        if (data.jobType === "דו צדדי") await syncSideB(sql, member.plantId, member.userId, drafts[0].id);
        if (data.jobType === "דו צדדי" && (data.sourceWoId || data.sourceQuoteId)) await sideBFromSource(sql, member.plantId, drafts[0].id, data.sourceWoId);
        return { id: drafts[0].id };
      }
      const taken = await sql<{ id: string }>`
        select id from work_orders
        where plant_id = ${member.plantId} and wo_no = ${order.job_no}
          and status in ('released', 'done')
      `;
      if (taken[0]) throw new MesError("לפקע הזו כבר יש עבודה ברצפה");
      const woId = crypto.randomUUID();
      await sql`
        insert into work_orders (
          id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by
        ) values (
          ${woId}, ${member.plantId}, ${order.job_no}, ${order.id}, ${data.qty}, ${gross},
          ${data.jobType}, ${data.linked}, ${"draft"}, ${member.userId}
        )
      `;
      if (data.sourceQuoteId) await copyFromQuote(sql, member.plantId, order.id, woId, data.sourceQuoteId);
      else if (data.sourceWoId) await copyExistingJob(sql, member.plantId, order.id, woId, data.sourceWoId);
      if (data.sourceQuoteId || data.sourceWoId) await alignSheets(sql, woId, order.id);
      if (data.jobType === "דו צדדי") await keepTwoSided(sql, member.plantId, woId, order.id);
      if (data.jobType === "דו צדדי") await syncSideB(sql, member.plantId, member.userId, woId);
      // צד ב׳ מהמקור: מקור דו צדדי — מצד ב׳ שלו; חד צדדי / הצעה — הכל כמו צד א׳
      if (data.jobType === "דו צדדי" && (data.sourceWoId || data.sourceQuoteId)) await sideBFromSource(sql, member.plantId, woId, data.sourceWoId);
      return { id: woId };
    });
  });
