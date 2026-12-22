/**
 * גרסאות הסוכנים (קריאה בלבד): בעלים ומנהל אדמיניסטרציה. מרכז התפעול עצמו (/ops) עבר למודול src/modules/ops_center.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { requireMember, requireRole, settle, type Result } from "./core";
import { judgeVersions, type AgentVersionView } from "@/lib/mes/rules/agent-versions";

/** the agents admin screen: which computer runs which agent version vs the site's (read-only) */
export const getAgentVersions = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<AgentVersionView[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const { agentVersionRows } = await import("@/lib/mes/agent-versions.server");
      return judgeVersions(await agentVersionRows(await getSql(), member.plantId, new Date().toISOString()), new Date());
    });
  });
