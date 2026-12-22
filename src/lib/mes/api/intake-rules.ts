/**
 * כללי הקליטה שנלמדו מתיקוני המשרד (קליטה שלומדת שלב B): הפעולות של אדם. הרשימה עצמה מגיעה עם מסך הדיוק (intakeAccuracy), בקריאה אחת.
 * • intakeRuleAct — בעלים ומנהל אדמיניסטרציה: לכבות כלל, להדליק, לנעוץ (נשאר דולק גם אחרי החטאות), לדחות הצעה, או לתקן את הערך.
 * • intakeRulesMode — בעלים בלבד: off (ברירת מחדל) / shadow (לומד ורושם, לא נוגע בקריאה) / on. נרשם ביומן המייל.
 * הלוגיקה: mail/intake-rules.server.ts, rules/intake-rules.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import type { RuleAction } from "@/lib/mes/mail/intake-rules.server";
import type { RulesMode } from "@/lib/mes/rules/intake-rules";
import { MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";

const ACTIONS: RuleAction[] = ["off", "on", "pin", "unpin", "reject", "edit"];

export const intakeRuleAct = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), action: (ACTIONS as string[]).includes(String(o.action)) ? (o.action as RuleAction) : null, value: str(o.value, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<true>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.id || !data.action) throw new MesError("פעולה לא מוכרת");
      const { actOnRule } = await import("@/lib/mes/mail/intake-rules.server");
      let found = false;
      try {
        found = await actOnRule(member.plantId, data.id, data.action, member.displayName, data.value);
      } catch (error) {
        throw new MesError(error instanceof Error ? error.message : "הפעולה נכשלה");
      }
      if (!found) throw new MesError("הכלל לא נמצא");
      return true as const;
    });
  });

export const intakeRulesMode = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { mode: o.mode === "off" || o.mode === "shadow" || o.mode === "on" ? (o.mode as RulesMode) : null };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ mode: RulesMode }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const { rulesMode, setRulesMode } = await import("@/lib/mes/mail/intake-rules.server");
      const now = await rulesMode(member.plantId);
      if (!data.mode || data.mode === now) return { mode: now };
      let mode: RulesMode;
      try {
        mode = await setRulesMode(member.plantId, data.mode);
      } catch {
        throw new MesError("הכללים עוד לא זמינים במסד (המיגרציה לא רצה)");
      }
      const { logMail } = await import("@/lib/mes/mail/ingest");
      await logMail(member.plantId, "settings", `כללי קליטה מתיקונים: ${mode === "on" ? "פעיל" : mode === "shadow" ? "מצב צל (לומד ורושם, לא משנה קריאה)" : "כבוי"}`, {}, member.displayName);
      return { mode };
    });
  });
