/**
 * סיכום קליטת ההזמנות למסך ולבוט (P3): הסיכום היומי של המייל ויומן המקור של כל שדה — בקריאה אחת (GET).
 * מנהל אדמיניסטרציה ובעלים (מי שרואה את תיבת ההזמנות בניהול). קריאה בלבד: לא מושך, לא פותח ולא משנה כלום.
 * החישוב: mail/intake-digest.server.ts ו־order-audit.server.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { IntakeDigest } from "@/lib/mes/mail/intake-digest.server";
import type { IntakeAccuracy } from "@/lib/mes/mail/intake-accuracy.server";
import type { InboxRaw } from "@/lib/mes/rules/intake-inbox";
import type { FieldAudit } from "@/lib/mes/order-audit.server";
import { num, obj, requireMember, requireRole, settle, type Result } from "./core";

export type IntakeReport = { digest: IntakeDigest; audit: FieldAudit };

export const intakeReport = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input ?? {});
    return { days: num(o.days) || 14, auditDays: num(o.auditDays) || 30 };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<IntakeReport>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const [{ intakeDigest }, { fieldAudit }] = await Promise.all([import("@/lib/mes/mail/intake-digest.server"), import("@/lib/mes/order-audit.server")]);
      const [digest, audit] = await Promise.all([intakeDigest(member.plantId, data.days), fieldAudit(member.plantId, data.auditDays)]);
      return { digest, audit };
    });
  });

/**
 * מסך דיוק הקריאה (לולאת הלמידה שלב 2): לכל לקוח ופורמט לפי שבוע, השדות שתוקנו הכי הרבה עם מה שנקרא מול מה שנשמר, והדוח של הזמנות
 * שהוקלדו ביד — בקריאה אחת. בעלים ומנהל אדמיניסטרציה. limit — כמה שורות בכל חלק (המסך מבקש עוד). קריאה בלבד.
 */
export const intakeAccuracy = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input ?? {});
    return { weeks: num(o.weeks) || 8, limit: num(o.limit) || 10, lite: o.lite === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<IntakeAccuracy>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const { intakeAccuracy: read } = await import("@/lib/mes/mail/intake-accuracy.server");
      return read(member.plantId, data);
    });
  });

/**
 * תיקוני המשרד לפי לקוח / לפי כלל (the owner 1.12): כל מה שהמסך המקובץ צריך בקריאה אחת, לתקופה של 7 / 30 / 90 ימים. הקיבוץ, הסינון והדפדוף
 * בדפדפן (rules/intake-inbox.ts). בעלים ומנהל אדמיניסטרציה. קריאה בלבד.
 */
export const intakeInbox = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input ?? {});
    return { days: num(o.days) || 30 };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<InboxRaw>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const { intakeInbox: read } = await import("@/lib/mes/mail/intake-inbox.server");
      return read(member.plantId, data);
    });
  });
