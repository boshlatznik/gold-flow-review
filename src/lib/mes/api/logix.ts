/**
 * LOGIX שלבים 4–5 למסך: בדיקות לפני אישור סידור, ודוח OTIF (קריאה בלבד). הלוגיקה ב־logix.server.ts.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { otifSummary, type OtifGroupBy, type OtifLine, type OtifRow } from "@/lib/mes/rules/logix-trip";
import { obj, requireManager, requireMember, settle, str, type Result } from "./core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const logixServer = () => import("@/lib/mes/logix.server");

const ymd = (v: unknown, dflt: string) => {
  const s = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : dflt;
};

export type ApprovalChecksView = { problems: string[]; blocking: boolean };

/** מה המסך מראה לפני "אישור": הבעיות, והאם המתג הופך אותן לחסימה */
export const approvalChecksView = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { day: ymd(o.day, israelYmd()), deviceId: str(o.deviceId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ApprovalChecksView>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const [problems, blocking] = await Promise.all([(await logixServer()).approvalChecks(sql, member.plantId, data.day, data.deviceId), (await logixServer()).logixSwitch(sql, member.plantId, "logix_blocks")]);
      return { problems, blocking };
    }),
  );

export type OtifView = { from: string; to: string; by: OtifGroupBy; tolerance: number; promisedTable: boolean; rows: OtifRow[]; total: OtifRow | null; lines: OtifLine[] };

const TOLERANCES = [0, 0.05, 0.1];

/** OTIF ללקוח / שבוע / חודש. ברירת מחדל: 90 הימים האחרונים */
export const otifView = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const today = israelYmd();
    const by = o.by === "week" || o.by === "month" ? o.by : "customer";
    const tolerance = TOLERANCES.includes(Number(o.tolerance)) ? Number(o.tolerance) : 0;
    return { from: ymd(o.from, addDaysYmd(today, -90)), to: ymd(o.to, today), by: by as OtifGroupBy, tolerance };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OtifView>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const { lines, promisedTable } = await (await logixServer()).otifLines(sql, member.plantId, data.from, data.to, data.tolerance);
      const total = otifSummary(lines.map((l) => ({ ...l, customer: "סה״כ" })), "customer")[0] ?? null;
      return { ...data, promisedTable, rows: otifSummary(lines, data.by), total, lines: lines.slice(0, 500) };
    }),
  );
