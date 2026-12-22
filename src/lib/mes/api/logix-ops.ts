/**
 * LOGIX שלב 2 — פונקציות למסך (סידור משלוחים → "חריגים והצעות", ושדות התאריך בתכנון השבוע). מנהל בלבד, במפעל שלו,
 * ורק כשהמודול logix_ops דולק. הכללים עצמם: src/lib/mes/logix-ops.server.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { ackInput, decideInput, promisedInput, proposeInput, requestedInput } from "@/lib/mes/logix-ops-input";
import { hasRole } from "@/lib/mes/rules/roles";
import type { LogixException, LogixProposal } from "@/lib/mes/logix-ops.server";
import { salesOnly } from "@/lib/mes/rules/roles";
import { MesError, obj, requireManager, requireMember, settle, type Result } from "./core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const deliveryActionsServer = () => import("@/lib/mes/delivery-actions.server");
const logixOpsServer = () => import("@/lib/mes/logix-ops.server");

export type { LogixException, LogixProposal } from "@/lib/mes/logix-ops.server";

async function logixManager(userId: string) {
  const member = await requireMember(userId);
  requireManager(member);
  // סוכן מכירות (מנהל עם תפקיד מכירות בלבד) רק מציע — לא מאשר, לא קובע תאריך, ולא רואה את כל הלקוחות (בעלים 22.11)
  if (salesOnly(member)) throw new MesError("סוכן מכירות רק מציע תאריך");
  (await logixOpsServer()).requireLogix(member);
  return member;
}

/** הפיד: קודם מעבר קריאה על הנתונים (מה חריג עכשיו), ואז הרשימה */
export const logixExceptionsView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ includeAcked: obj(input).includeAcked === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<LogixException[]>> =>
    settle(async () => {
      const member = await logixManager(context.userId);
      const sql = await getSql();
      await (await logixOpsServer()).scanExceptions(sql, member.plantId);
      return (await logixOpsServer()).listExceptions(sql, member.plantId, data.includeAcked);
    }),
  );

export const ackLogixException = createServerFn({ method: "POST" })
  .validator(ackInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => settle(async () => (await logixOpsServer()).ackExceptionCore(await logixManager(context.userId), data)));

export const logixProposalsView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ open: LogixProposal[]; decided: LogixProposal[] }>> =>
    settle(async () => {
      const member = await logixManager(context.userId);
      const sql = await getSql();
      const [open, decided] = await Promise.all([(await logixOpsServer()).listProposals(sql, member.plantId, true), (await logixOpsServer()).listProposals(sql, member.plantId, false)]);
      return { open, decided: decided.slice(0, 30) };
    }),
  );

export const decideLogixProposal = createServerFn({ method: "POST" })
  .validator(decideInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ decision: "approved" | "rejected" }>> => settle(async () => (await logixOpsServer()).decideProposalCore(await logixManager(context.userId), data)));

export const proposeLogix = createServerFn({ method: "POST" })
  .validator(proposeInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      if (member.role === "manager" && !salesOnly(member)) return (await logixOpsServer()).proposeCore(await logixManager(context.userId), data);
      // סוכן מכירות שאינו מנהל (בעלים 22.11): מציע תאריך מובטח בלבד — לא מאשר, לא המלצה חופשית
      if (!member.salesAgent && !salesOnly(member)) throw new MesError("רק מנהל או סוכן מכירות מציעים תאריך");
      (await logixOpsServer()).requireLogix(member);
      if (data.kind !== "promise") throw new MesError("סוכן מציע רק תאריך מובטח");
      return (await logixOpsServer()).proposeCore(member, { ...data, source: "agent" });
    }),
  );

export const setRequestedDate = createServerFn({ method: "POST" })
  .validator(requestedInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => settle(async () => (await logixOpsServer()).setRequestedCore(await logixManager(context.userId), data)));

export const setPromisedDate = createServerFn({ method: "POST" })
  .validator(promisedInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => settle(async () => (await logixOpsServer()).setPromisedCore(await logixManager(context.userId), data)));

/** ניהול → משאית: מתן / הסרה של propose + exceptions למפתח הבוט. בעלים ואדמיניסטרציה, רק כשהמודול דולק */
export const setLogisticsBotLogixScopes = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ on: obj(input).on === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string[]>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasRole(member, "owner", "admin")) throw new MesError("המפתח של בוט הלוגיסטיקה רק לבעלים ולאדמיניסטרציה");
      (await logixOpsServer()).requireLogix(member);
      const sql = await getSql();
      const row = (await sql<{ scopes: string[] }>`select scopes from logistics_bot where plant_id = ${member.plantId}`)[0];
      if (!row) throw new MesError("עוד אין מפתח לבוט");
      const rest = (row.scopes ?? []).filter((s) => s !== "propose" && s !== "exceptions");
      const scopes = data.on ? [...rest, "propose", "exceptions"] : rest;
      await sql`update logistics_bot set scopes = ${JSON.stringify(scopes)}::jsonb where plant_id = ${member.plantId}`;
      await (await deliveryActionsServer()).logUserAction(sql, member, "setLogisticsBotLogixScopes", data, [], { before: row.scopes ?? [], after: scopes });
      return scopes;
    }),
  );
