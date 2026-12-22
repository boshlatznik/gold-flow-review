/** LOGIX — אישור QA (בעלים 22.11). מאשרים: הבעלים, עובד המחסן, מנהל ייצור, אדמיניסטרציה. ההגדרה (לכל משטח / לפקע / בלי): הבעלים */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { hasRole } from "@/lib/mes/rules/roles";
import { canApproveQa, isQaScope, qaGroups, type QaGroup, type QaScope } from "@/lib/mes/rules/pallet-qa";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const deliveryActionsServer = () => import("@/lib/mes/delivery-actions.server");

/** מסך ה־QA: ההגדרה, מי שמסתכל, והמשטחים שממתינים למשלוח. בלי הגדרה (null) — ריק, ושום שאילתה על משטחים */
export type QaView = { scope: QaScope | null; owner: boolean; canApprove: boolean; groups: QaGroup[] };

export const palletQaView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<QaView>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      const { qaScopeOf, qaWaiting } = await import("@/lib/mes/logix-qa.server");
      const scope = await qaScopeOf(sql, member.plantId);
      const owner = hasRole(member, "owner");
      if (!scope) return { scope: null, owner, canApprove: false, groups: [] };
      const canApprove = canApproveQa(member, member.machines);
      // עובד בלי מכונה בממתין למשלוח לא רואה את המחסן
      const sees = canApprove || member.role === "manager";
      return { scope, owner, canApprove, groups: sees ? qaGroups(scope, await qaWaiting(sql, member.plantId, scope)) : [] };
    }),
  );

export const approvePalletQa = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ woId: str(obj(input).woId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ scope: QaScope; subject: string }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      if (!canApproveQa(member, member.machines)) throw new MesError("אישור QA: הבעלים, עובד המחסן, מנהל ייצור או אדמיניסטרציה");
      if (!data.woId) throw new MesError("חסר משטח");
      const sql = await getSql();
      const { approveQaCore } = await import("@/lib/mes/logix-qa.server");
      const r = await approveQaCore(sql, member, data.woId);
      await (await deliveryActionsServer()).logUserAction(sql, member, "approvePalletQa", { woId: data.woId, ...r }, [], { strict: true });
      return r;
    }),
  );

/** null = אין QA במפעל */
export const setQaScope = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const s = obj(input).scope;
    return { scope: isQaScope(s) ? s : null };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const sql = await getSql();
      await sql`
        insert into truck_settings (plant_id, logix_qa) values (${member.plantId}, ${data.scope})
        on conflict (plant_id) do update set logix_qa = excluded.logix_qa
      `;
      await (await deliveryActionsServer()).logUserAction(sql, member, "setQaScope", data, [], { strict: true });
      return true;
    }),
  );
