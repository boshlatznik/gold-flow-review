/**
 * בדיקת קבלה לכללי השער (תוכנית קליטת ההזמנות P1-3): אילו פריטים שממתינים בתור האישורים היו נסגרים היום בכללים שלפני ה־AI.
 * קריאה בלבד (GET): לא משנה הצעות, לא דוחה ולא לומדת. מנהל אדמיניסטרציה / בעלים.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { requireMember, requireRole, settle } from "./core";
import type { Result } from "./core";
import type { RegateRow } from "@/lib/mes/mail/pre-rules.server";

export type RegatePreview = { checked: number; wouldClose: RegateRow[] };

export const regatePreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<RegatePreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const { regatePreview: run } = await import("@/lib/mes/mail/pre-rules.server");
      return run(member.plantId);
    });
  });
