/**
 * הייבוא מחשבשבת בהקמת המפעל (the owner 9.12: "ייבוא לקוחות ופריטים. בשלב זה הייבוא יהיה מחשבשבת או מקובץ"): מנהל אדמיניסטרציה ובעלים,
 * רק למפעל שלו. "מחשבשבת" זמין רק כשיש למפעל שרת GOLD FLOW Server עם תפקיד חשבשבת שמחובר עכשיו. הלוגיקה ב־erp-read.server.ts;
 * הקליטה עצמה היא הצינור של builder C (importRows), שמקבל את השורות עם ההתאמה הקבועה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";

export type ErpAvailability = { available: boolean; serverName?: string };
export type ErpReadPoll =
  | { state: "waiting" }
  | { state: "failed"; error: string; companies: string[] }
  | { state: "done"; kind: "customers" | "items"; page: number; done: boolean; nextPage: number | null; batch: { kind: "customers" | "items"; source: "hashavshevet"; rows: Record<string, string>[]; mapping: Record<string, string> } };

/** קוד השגיאה של הלוגיקה → משפט בעברית (המסך מתרגם לפי הנוסח, server()) */
async function erp<T>(fn: (lib: typeof import("@/lib/mes/erp-read.server")) => Promise<T>): Promise<T> {
  const lib = await import("@/lib/mes/erp-read.server");
  try {
    return await fn(lib);
  } catch (e) {
    if (e instanceof lib.ErpReadError) {
      if (e.code === "no-server") throw new MesError("אין למפעל שרת עם תפקיד חשבשבת. אפשר לייבא מקובץ");
      if (e.code === "offline") throw new MesError("השרת של חשבשבת לא מחובר עכשיו. בדקו שהמחשב דולק, או ייבאו מקובץ");
      if (e.code === "unknown") throw new MesError("הבקשה לא נמצאה");
      throw new MesError("בקשה לא תקינה");
    }
    throw e;
  }
}

export const erpImportAvailable = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ErpAvailability>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      return erp((lib) => lib.erpImportAvailable(sql, member.plantId));
    }),
  );

export const erpReadStart = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    const o = obj(input);
    return { kind: str(o.kind, 20), page: Number(o.page ?? 0), company: str(o.company, 64) };
  })
  .handler(async ({ context, data }): Promise<Result<{ id: string }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      return erp((lib) => lib.queueErpRead(sql, { plantId: member.plantId, userId: context.userId, kind: data.kind, page: data.page, company: data.company }));
    }),
  );

export const erpReadPoll = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .handler(async ({ context, data }): Promise<Result<ErpReadPoll>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      return erp((lib) => lib.erpReadState(sql, { plantId: member.plantId, id: data.id }));
    }),
  );
