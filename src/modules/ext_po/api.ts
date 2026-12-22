/**
 * עבודה אצל ספקים (מודול ext_po, הבעלים 9.12.2026) — פונקציות השרת של המסכים. כל פונקציה מסרבת כשהמודול כבוי במפעל.
 * צפייה: בעלים, אדמיניסטרציה, ייצור. אישור, שליחה וביטול: בעלים או אדמיניסטרציה. בחירת ספק לשלב / לפקע: ייצור, אדמיניסטרציה, בעלים.
 * הגדרות (שם הלקוח בהזמנה, מתג המייל): בעלים. פורטל הספק: משתמש של ספק רואה רק את ההזמנות של הספק שלו שנשלחו לפורטל.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { hasRole } from "@/lib/mes/rules/roles";
import { MesError, obj, requireMember, requireModule, settle, str, type Member, type Result } from "@/lib/mes/api/core";
import {
  ackRevisions,
  approveJobOrder,
  cancelJobOrder,
  jobOrderPdf,
  jobOrderView,
  jobSupplierRows,
  listJobOrders,
  requireViewer,
  saveExtSettings,
  sendJobOrder,
  setJobSupplier,
  setStageSupplier,
  stageSupplierRows,
  supplierJobOrders,
  syncJob,
  syncOpenJobs,
  type JobOrderRow,
  type JobOrderView,
  type JobSupplierRow,
  type StageSupplierRow,
} from "@/modules/ext_po/server/job-po.server";

async function member(userId: string, opts: { partner?: boolean } = {}): Promise<Member> {
  const m = await requireMember(userId, opts);
  requireModule(m, "ext_po");
  return m;
}

export const extJobOrders = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ woId: str(obj(input).woId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<JobOrderRow[]>> =>
    settle(async () => {
      const m = await member(context.userId);
      requireViewer(m);
      const sql = await getSql();
      // הטיוטות מתעדכנות כשמסתכלים: כמות / מאפיינים שהשתנו בדרך שלא עוברת בשקע
      if (data.woId) await syncJob(sql, m.plantId, data.woId);
      else await syncOpenJobs(sql, m.plantId);
      return listJobOrders(sql, m.plantId, data.woId);
    }),
  );

export const extJobOrder = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<JobOrderView & { canApprove: boolean }>> =>
    settle(async () => {
      const m = await member(context.userId);
      requireViewer(m);
      const sql = await getSql();
      const first = await jobOrderView(sql, m.plantId, data);
      if (first.status !== "cancelled") await syncJob(sql, m.plantId, first.woId);
      const v = await jobOrderView(sql, m.plantId, data);
      return { ...v, canApprove: hasRole(m, "admin") };
    }),
  );

const idOf = (input: unknown) => str(obj(input).id, 80);

export const extJobApprove = createServerFn({ method: "POST" })
  .validator(idOf)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ number: number }>> =>
    settle(async () => {
      const m = await member(context.userId);
      return withTransaction((sql) => approveJobOrder(sql, m, data));
    }),
  );

export const extJobCancel = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80), reason: str(obj(input).reason, 300) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> =>
    settle(async () => {
      const m = await member(context.userId);
      await withTransaction((sql) => cancelJobOrder(sql, m, data.id, data.reason));
      return null;
    }),
  );

export const extJobAck = createServerFn({ method: "POST" })
  .validator(idOf)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> =>
    settle(async () => {
      const m = await member(context.userId);
      await ackRevisions(await getSql(), m, data);
      return null;
    }),
  );

export const extJobSend = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80), emails: str(obj(input).emails, 800), portal: obj(input).portal === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ to: string[]; portal: boolean }>> =>
    settle(async () => {
      const m = await member(context.userId);
      return sendJobOrder(await getSql(), m, data.id, { emails: data.emails, portal: data.portal });
    }),
  );

/** ה־PDF (base64) של הזמנה מאושרת. משתמש של ספק — רק הזמנה של הספק שלו שנשלחה לפורטל */
export const extJobPdf = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ base64: string; filename: string }>> =>
    settle(async () => {
      const m = await member(context.userId, { partner: true });
      const sql = await getSql();
      if (m.partnerId) {
        if (!(await supplierJobOrders(sql, m)).some((o) => o.id === data)) throw new MesError("ההזמנה לא נמצאה");
      } else requireViewer(m);
      const { pdf, number } = await jobOrderPdf(sql, m.plantId, data);
      return { base64: Buffer.from(pdf).toString("base64"), filename: `PO-${number.replace("/", "-")}.pdf` };
    }),
  );

export const extJobSuppliers = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ rows: JobSupplierRow[]; suppliers: { id: string; name: string }[] }>> =>
    settle(async () => {
      const m = await member(context.userId);
      requireViewer(m);
      return jobSupplierRows(await getSql(), m.plantId, data);
    }),
  );

export const extSetJobSupplier = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), centerId: str(o.centerId, 40), partnerId: o.partnerId === null ? null : str(o.partnerId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> =>
    settle(async () => {
      const m = await member(context.userId);
      await setJobSupplier(await getSql(), m, data.woId, data.centerId, data.partnerId);
      return null;
    }),
  );

export const extStageSuppliers = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ rows: StageSupplierRow[]; suppliers: { id: string; name: string }[]; showCustomer: boolean; mailOn: boolean }>> =>
    settle(async () => {
      const m = await member(context.userId);
      requireViewer(m);
      return stageSupplierRows(await getSql(), m.plantId);
    }),
  );

export const extSetStageSupplier = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ centerId: str(obj(input).centerId, 40), partnerId: str(obj(input).partnerId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> =>
    settle(async () => {
      const m = await member(context.userId);
      await setStageSupplier(await getSql(), m, data.centerId, data.partnerId);
      return null;
    }),
  );

export const extSaveSettings = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ showCustomer: obj(input).showCustomer === true, mailOn: obj(input).mailOn === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> =>
    settle(async () => {
      const m = await member(context.userId);
      await saveExtSettings(await getSql(), m, data);
      return null;
    }),
  );

/** פורטל הספק: ההזמנות של הספק של המשתמש */
export const extSupplierOrders = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<JobOrderView[]>> =>
    settle(async () => {
      const m = await member(context.userId, { partner: true });
      return supplierJobOrders(await getSql(), m);
    }),
  );
