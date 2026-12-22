/**
 * DISPATCH-V2 — משימות לנהג (the owner 1.12): יצירה וביטול מהמשרד. השיבוץ — assignTrucks עם "task:<id>", כמו כל תחנה.
 * הכללים ב־rules/truck-tasks.ts, הקריאה והכתיבה ב־truck-tasks.server.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { withTransaction } from "@/lib/db";
import { MesError, obj, requireManager, requireMember, requireModule, settle, str, type Result } from "./core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection)
const tasksServer = () => import("@/lib/mes/truck-tasks.server");
const deliveryActionsServer = () => import("@/lib/mes/delivery-actions.server");

export const createTruckTask = createServerFn({ method: "POST" })
  .validator((input: unknown) => input)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "new_app");
      requireManager(member);
      const { readTaskInput } = await import("@/lib/mes/rules/truck-tasks");
      const input = readTaskInput(data);
      if ("error" in input) throw new MesError(input.error);
      return withTransaction(async (tx) => {
        const r = await (await tasksServer()).createTask(tx, member, input);
        await (await deliveryActionsServer()).logUserAction(tx, member, "createTask", input, [r.id], { strict: true });
        return r;
      });
    });
  });

export const cancelTruckTask = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80), reason: str(obj(input).reason, 200) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "new_app");
      requireManager(member);
      await withTransaction(async (tx) => {
        const at = await (await tasksServer()).cancelTask(tx, member, data.id);
        if (at.day && at.deviceId) {
          await (await import("@/lib/mes/logix.server")).guardLockedChange(tx, member, "cancelTask", [{ day: at.day, deviceId: at.deviceId }], data.reason);
          await tx`update truck_day_plans set stale = true, status = case when status = 'approved' and received_at is not null then status else 'draft' end, approved_at = case when status = 'approved' and received_at is not null then approved_at else null end, approved_by_name = case when status = 'approved' and received_at is not null then approved_by_name else '' end where plant_id = ${member.plantId} and day = ${at.day}::date and device_id = ${at.deviceId} and jsonb_array_length(stops) > 0`;
        }
        await (await deliveryActionsServer()).logUserAction(tx, member, "cancelTask", data, [data.id], { strict: true });
      });
      return true;
    });
  });
