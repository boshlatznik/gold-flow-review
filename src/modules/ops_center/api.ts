/**
 * מרכז תפעול (/ops) — מודול ops_center (שלב B של פיצול המודולים, src/lib/platform/module-registry.ts). בעלים ומנהל אדמיניסטרציה,
 * קריאה בלבד, ורק כשהמודול פעיל במפעל (דולק כברירת מחדל: היה חלק מהליבה). הנתונים: server/ops-center.server.ts; הכללים: rules/ops-center.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import {
  requireMember,
  requireModule,
  requireRole,
  settle,
  type Result,
} from "@/lib/mes/api/core";
import type { OpsCenter } from "./rules/ops-center";
import type { QueryStats } from "@/lib/mes/rules/query-stats";

export type { OpsCenter, QueryStats };

/** the /ops computation's cache: a minute, per plant (plant-cache.server.ts) */
export const OPS_CACHE = "ops-center";
export const DASHBOARD_TTL_S = 60;

export const getOpsCenter = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<OpsCenter>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "ops_center");
      requireRole(member, "admin");
      const { opsCenter } =
        await import("@/modules/ops_center/server/ops-center.server");
      // one computation a minute per plant, whoever has /ops open (audit 2026-12, PR-7): each open tab refreshes every 2 minutes and
      // a computation is ~15 queries plus GitHub calls. It is a read-only dashboard; its own clock (at) says how old it is
      const { cachedForPlant } = await import("@/lib/mes/plant-cache.server");
      const sql = await getSql();
      return cachedForPlant(OPS_CACHE, member.plantId, () => opsCenter(sql, member.plantId), DASHBOARD_TTL_S);
    });
  });

/**
 * The heaviest database queries (audit PR-4). They are the whole database's, every plant's, so only the owner sees them, never a plant
 * administrator (requireMember already refuses a trial plant). The statements carry $1, $2… instead of values: no customer data.
 */
export const getQueryStats = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<QueryStats | null>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireModule(member, "ops_center");
      requireRole(member, "owner");
      const { latestQueryStats } = await import("@/lib/mes/query-stats.server");
      return latestQueryStats(await getSql());
    });
  });
