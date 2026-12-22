/**
 * נייר: קליטה במחסן (/receive/paper, מסך עובד), "נייר לפקעות" (/purchasing/paper) והנייר של פקע בכרטיס הפקע (הבעלים 30.11.2026).
 * השרת: server/paper.server.ts, הכללים: rules/paper.ts. שום דבר לא יוצא לספק ולא נכתב לחשבשבת מכאן: טיוטות בלבד, והאישור /
 * השליחה במסך ההזמנה כמו היום.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { MesError, obj, requireMember, requireModule, settle, str, type Member, type Result } from "@/lib/mes/api/core";
import { hasRole } from "@/lib/mes/rules/roles";
import { hasGrant, hasModule } from "@/modules/registry";
import type { PaperPo, PaperUnit } from "@/modules/purchasing/rules/paper";
import type { JobPaperStatus, PaperNeedsView, PaperReceiptRow, StockRow } from "@/modules/purchasing/server/paper.server";

// .server — רק בתוך ה־handler (TanStack Start import protection)
const paperServer = () => import("@/modules/purchasing/server/paper.server");

/** מחסנאי (הרשאה בכרטיס העובד), אדמיניסטרציה, מנהל הייצור; הבעלים תמיד */
async function keeperMember(userId: string): Promise<Member> {
  const member = await requireMember(userId, { partner: true });
  requireModule(member, "purchasing");
  if (!(hasRole(member, "admin", "production") || hasGrant(member, "purchasing.receive"))) throw new MesError("קליטת נייר — למחסנאי, לאדמיניסטרציה ולמנהל הייצור");
  return member;
}

/** "נייר לפקעות": אדמיניסטרציה ומנהל הייצור; הבעלים תמיד */
async function managerMember(userId: string): Promise<Member> {
  const member = await requireMember(userId);
  requireModule(member, "purchasing");
  if (!hasRole(member, "admin", "production")) throw new MesError("נייר לפקעות — לאדמיניסטרציה ולמנהל הייצור");
  return member;
}

const numIn = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : NaN;
};
const UNITS: PaperUnit[] = ["sheets", "kg", "ton"];

export type PaperReceiveToday = { pos: PaperPo[]; recent: PaperReceiptRow[]; stock: StockRow[] };

export const paperReceiveToday = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PaperReceiveToday>> =>
    settle(async () => {
      const member = await keeperMember(context.userId);
      const sql = await getSql();
      const s = await paperServer();
      const [pos, recent, stock] = await Promise.all([s.paperPos(sql, member.plantId), s.recentPaperReceipts(sql, member.plantId, 7), s.stockList(sql, member.plantId)]);
      // המחסנאי לא צריך את ההערות של המשרד על הקבלה לחשבשבת
      return { pos, recent: recent.slice(0, 15).map((r) => ({ ...r, hashNote: "" })), stock };
    }),
  );

export const paperReceiveSubmit = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const photo = typeof o.photo === "string" ? o.photo : "";
    if (photo.length > 4_000_000) throw new MesError("הצילום גדול מדי");
    return {
      poId: str(o.poId, 80) || null,
      supplierName: str(o.supplierName, 80),
      lines: (Array.isArray(o.lines) ? o.lines : []).slice(0, 40).map((x) => {
        const l = obj(x);
        const unit = UNITS.includes(l.unit as PaperUnit) ? (l.unit as PaperUnit) : "sheets";
        return { poLineId: str(l.poLineId, 80) || null, material: str(l.material, 80), gsm: numIn(l.gsm), w: numIn(l.w), l: numIn(l.l), qty: numIn(l.qty), unit };
      }),
      noteNumber: str(o.noteNumber, 40),
      photo,
      note: str(o.note, 300),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; warn: string[]; hash: string }>> =>
    settle(async () => {
      const member = await keeperMember(context.userId);
      const { receivePaper } = await paperServer();
      const done = await receivePaper(await getSql(), member, data);
      return { id: done.id, warn: done.check.warn, hash: done.hash };
    }),
  );

export const paperNeeds = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PaperNeedsView>> =>
    settle(async () => {
      const member = await managerMember(context.userId);
      return (await paperServer()).paperNeedsView(await getSql(), member.plantId);
    }),
  );

export const paperSyncDrafts = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ orders: number; lines: number; removed: number }>> =>
    settle(async () => {
      const member = await managerMember(context.userId);
      const { syncPaperDrafts } = await paperServer();
      return withTransaction((tx) => syncPaperDrafts(tx, member));
    }),
  );

export const paperReview = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(obj(input).id, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<null>> =>
    settle(async () => {
      const member = await managerMember(context.userId);
      await (await paperServer()).reviewPaperReceipt(await getSql(), member, data);
      return null;
    }),
  );

export const paperCount = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { material: str(o.material, 80), gsm: numIn(o.gsm), w: numIn(o.w), l: numIn(o.l), sheets: numIn(o.sheets), note: str(o.note, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ diff: number }>> =>
    settle(async () => {
      const member = await managerMember(context.userId);
      return (await paperServer()).countPaper(await getSql(), member, data);
    }),
  );

/** הנייר של פקע אחת (כרטיס הפקע): כל חבר במפעל, בלי ספקים ומחירים. מודול כבוי — null */
export const paperJob = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<JobPaperStatus | null>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      if (!hasModule(member, "purchasing")) return null;
      const s = await (await paperServer()).jobPaperStatus(await getSql(), member.plantId, data);
      return hasRole(member, "admin", "production") ? s : { ...s, orders: [] };
    }),
  );
