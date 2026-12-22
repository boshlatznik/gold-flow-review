/**
 * החזרת משטח שנסגר בתנועת תיקון (ולא בתעודה) לממתין למשלוח, והדוח של מה שהתיקון הזה השאיר לא עקבי (CTO 23.11, 1003424/15 ו־/16, 26/00070).
 *
 * • reopenPalletCore: בעלים / אדמיניסטרציה בלבד (בשרת). המשטח חייב להיות סגור בגלל תנועת fix; לא בתעודה פעילה, לא בטיוטת סריקה ולא בקרטונים של טיוטה.
 *   סיבה חובה. טרנזקציה אחת: נועלים את הפקע, משחזרים (מהצילום שבתנועה; בלי צילום — מהמסלול), legacy_shipped מתאפס, תנועת fix חדשה (שקופה לביטול)
 *   ושורה ביומן הפעולות (before / after / סיבה / מי / מתי). הרצה חוזרת על משטח שכבר חזר: לא עושה כלום ולא כותבת שורה שנייה.
 * • palletClosureOf: בסריקה — הסיבה שהמשטח לא בממתין ("נסגר ידנית ב־<תאריך> (התאמת מלאי)"), ואם המשתמש רשאי להחזיר.
 * • fixClosedReport: דוח קריאה בלבד של הזמנות שהתיקון נגע בהן וה"מוכן" שלהן לא מתיישב עם מה שהונפק. לא מתקן כלום — הבעלים מחליט.
 * לא עושה: לא נוגע בתעודות, בכמויות של ההזמנה או בחשבשבת.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { hasRole } from "@/lib/mes/rules/roles";
import { captureSnap, applySnap, writeMovement, type WoSnap } from "./movements";
import { MesError, obj, requireMember, requireRole, settle, str, type Member, type Result } from "./core";
import { stockByOrder } from "./stock";
import { closedByFix, onNoteText, reopenPlan, reopenReasonOk, reportRow, REOPEN_NEEDS_REASON, type MoveRow, type ReportRow } from "@/lib/mes/rules/pallet-reopen";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { fmtDate } from "@/lib/mes/rules/dates";
import { skipInfoSteps } from "./info-steps";

export const FIX_TAG_DEFAULT = "fix-ship-q-2211";

type PalletRow = { id: string; wo_no: string; status: string; legacy_shipped: boolean; order_id: string; qty: number };

async function palletOf(sql: Sql, plantId: string, woId: string, lock = false): Promise<PalletRow | undefined> {
  const q = lock
    ? sql<PalletRow>`select w.id, w.wo_no, w.status, w.legacy_shipped, w.order_id, w.qty from work_orders w where w.id = ${woId} and w.plant_id = ${plantId} and exists (select 1 from pallets p where p.dest_wo_id = w.id) for update`
    : sql<PalletRow>`select w.id, w.wo_no, w.status, w.legacy_shipped, w.order_id, w.qty from work_orders w where w.id = ${woId} and w.plant_id = ${plantId} and exists (select 1 from pallets p where p.dest_wo_id = w.id)`;
  return (await q)[0];
}

async function movesOf(sql: Sql, plantId: string, woId: string): Promise<MoveRow[]> {
  const rows = await sql<{ id: string; kind: string; summary: string; at: string; snapshot: string; undone: boolean }>`
    select id, kind, summary, created_at::text as at, snapshot, undone_at is not null as undone from movements where work_order_id = ${woId} and plant_id = ${plantId}
  `;
  return rows.map((r) => ({ ...r, undone: Boolean(r.undone) }));
}

/** תעודות פעילות שהמשטח מופיע בהן (וטיוטות סריקה): מונע החזרה */
export async function palletOnNotes(sql: Sql, plantId: string, woId: string): Promise<string[]> {
  const notes = await sql<{ doc_no: string }>`
    select d.doc_no from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = ${woId} and dp.plant_id = ${plantId} and d.plant_id = ${plantId} and d.status <> 'cancelled'
    union
    select d.doc_no from delivery_boxes b join deliveries d on d.id = b.delivery_id where (b.wo_id = ${woId} or b.pallet_wo_id = ${woId}) and b.plant_id = ${plantId} and d.plant_id = ${plantId} and d.status <> 'cancelled'
  `;
  const drafts = await sql<{ n: number }>`
    select (select count(*) from ship_scan_pallets sp where sp.wo_id = ${woId} and sp.plant_id = ${plantId}) + (select count(*) from ship_scan_boxes sb where sb.wo_id = ${woId} and sb.plant_id = ${plantId}) as n
  `;
  const out = notes.map((n) => docLabel(n.doc_no));
  if (Number(drafts[0]?.n ?? 0) > 0) out.push("טיוטת סריקה");
  return out;
}

export type PalletClosure = { woId: string; woNo: string; closedAt: string; summary: string; canReopen: boolean; onNotes: string[] };

/** בסריקה: המשטח סגור בגלל תיקון? (null = לא, ואז הסריקה אומרת את מה שאמרה תמיד) */
export async function palletClosureOf(sql: Sql, member: Pick<Member, "plantId" | "role" | "roles">, woId: string): Promise<PalletClosure | null> {
  const p = await palletOf(sql, member.plantId, woId);
  if (!p) return null;
  const move = closedByFix(await movesOf(sql, member.plantId, p.id), { status: p.status, legacyShipped: p.legacy_shipped });
  if (!move) return null;
  const onNotes = await palletOnNotes(sql, member.plantId, p.id);
  return { woId: p.id, woNo: p.wo_no, closedAt: fmtDate(move.at), summary: move.summary, canReopen: canReopen(member) && !onNotes.length, onNotes };
}

/** בעלים או מנהל אדמיניסטרציה */
export function canReopen(member: Pick<Member, "role" | "roles">): boolean {
  return hasRole(member, "admin");
}

export type ReopenInput = { woId: string; reason: string };
export type ReopenResult = { changed: boolean; woNo: string; restoredFrom: "snapshot" | "derived" | "already" };

export async function reopenPalletCore(member: Member, data: ReopenInput): Promise<ReopenResult> {
  requireRole(member, "admin");
  const reason = reopenReasonOk(data.reason);
  if (!reason) throw new MesError(REOPEN_NEEDS_REASON);
  return withTransaction(async (sql) => {
    const p = await palletOf(sql, member.plantId, data.woId, true);
    if (!p) throw new MesError("לא נמצא משטח");
    const steps = await sql<{ id: string; seq: number; center_id: string; status: string }>`select id, seq, center_id, status from route_steps where work_order_id in (select w.id from work_orders w where w.id = ${p.id} and w.plant_id = ${member.plantId}) order by seq`;
    const moves = await movesOf(sql, member.plantId, p.id);
    // כבר ממתין למשלוח (הרצה חוזרת / שתי לחיצות): לא עושים כלום ולא כותבים שורה שנייה
    if (p.status === "released" && steps.some((s) => s.center_id === "ship" && s.status === "active")) return { changed: false, woNo: p.wo_no, restoredFrom: "already" as const };
    const closing = closedByFix(moves, { status: p.status, legacyShipped: p.legacy_shipped });
    if (!closing) throw new MesError(`${p.wo_no}: אין תנועת תיקון מזוהה שסגרה את המשטח (או שיש עליו תנועת משלוח) — אפשר להחזיר רק משטח שנסגר בתיקון הידני`);
    const onNotes = await palletOnNotes(sql, member.plantId, p.id);
    if (onNotes.length) throw new MesError(onNoteText(onNotes));
    const plan = reopenPlan(closing, steps);
    const beforeSnap = await captureSnap(member.plantId, p.id, sql);
    const before = { status: p.status, legacyShipped: p.legacy_shipped, steps: steps.map((s) => `${s.center_id}:${s.status}`), qty: Number(p.qty) };
    if (plan.from === "snapshot") {
      if (plan.full) await applySnap(member.plantId, p.id, plan.snap as unknown as WoSnap, sql);
      else {
        // הצילום הרזה (תיקון 22.11): סטטוס השלבים לפי המזהה שלהם, וסטטוס הפקע
        for (const st of plan.snap.steps) await sql`update route_steps set status = ${st.status} where id = ${st.id} and work_order_id in (select w.id from work_orders w where w.id = ${p.id} and w.plant_id = ${member.plantId})`;
        await sql`update work_orders set status = ${plan.snap.status} where id = ${p.id} and plant_id = ${member.plantId}`;
        await skipInfoSteps(sql, p.id);
      }
    } else {
      if (plan.activate) await sql`update route_steps set status = 'active' where id = ${plan.activate} and work_order_id in (select w.id from work_orders w where w.id = ${p.id} and w.plant_id = ${member.plantId})`;
      else await sql`insert into route_steps (id, work_order_id, seq, center_id, status) values (${`reopen-ship-${p.id}`}, ${p.id}, ${plan.addShipSeq ?? 1}, 'ship', 'active')`;
      await sql`update work_orders set status = 'released' where id = ${p.id} and plant_id = ${member.plantId}`;
      await skipInfoSteps(sql, p.id);
    }
    // legacy_shipped חוזר למה שהיה לפני הסגירה (הצילום יודע; משטח שהיה legacy_shipped קודם נשאר כך). בלי צילום, או בצילום בלי השדה: הסגירה היא שסימנה
    const wasLegacy = plan.from === "snapshot" && typeof plan.snap.legacyShipped === "boolean" ? plan.snap.legacyShipped : false;
    await sql`update work_orders set legacy_shipped = ${wasLegacy} where id = ${p.id} and plant_id = ${member.plantId}`;
    // המשטח חוזר גם בשורת הסימון של הצבעה לתחנה: סימן ה"מחסן" שהתיקון הוסיף יורד
    await sql`update pallets set to_center = 'ship' where dest_wo_id = ${p.id} and plant_id = ${member.plantId} and to_center <> 'ship' and kind = 'split'`;
    const after = (await sql<{ status: string; legacy_shipped: boolean; qty: number }>`select status, legacy_shipped, qty from work_orders where id = ${p.id} and plant_id = ${member.plantId}`)[0]!;
    const afterSteps = await sql<{ center_id: string; status: string }>`select center_id, status from route_steps where work_order_id in (select w.id from work_orders w where w.id = ${p.id} and w.plant_id = ${member.plantId}) order by seq`;
    await writeMovement(member.plantId, p.id, member.userId, "fix", `הוחזר לממתין למשלוח (${plan.from === "snapshot" ? "מהצילום" : "מהמסלול"}) · ${reason}`.slice(0, 400), beforeSnap, sql);
    const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
    await logUserAction(sql, member, "pallet.reopen", { woNo: p.wo_no, restoredFrom: plan.from, restoredLegacyShipped: wasLegacy, closedBy: closing.id }, [p.id], {
      strict: true,
      reason,
      before,
      after: { status: after.status, legacyShipped: after.legacy_shipped, steps: afterSteps.map((s) => `${s.center_id}:${s.status}`), qty: Number(after.qty) },
    });
    return { changed: true, woNo: p.wo_no, restoredFrom: plan.from };
  });
}

export const reopenPallet = createServerFn({ method: "POST" })
  .validator((input: unknown): ReopenInput => ({ woId: str(obj(input).woId, 80), reason: str(obj(input).reason, 300) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ReopenResult>> => {
    return settle(async () => reopenPalletCore(await requireMember(context.userId), data));
  });

/* ───────────── הדוח (קריאה בלבד) ───────────── */

export type FixReportRow = ReportRow & { orderId: string; palletNos: string[] };

/**
 * הזמנות שמשטחים שלהן נסגרו בתיקון (tag: חלק ממזהה התנועה או מהטקסט שלה; ברירת מחדל התיקון של 22.11) ומוכן מול מונפק לא מתיישב.
 * "מוכן" — כמו המחסן, כולל משטחים שיצאו בתעודה ומסומנים legacy_shipped. "מונפק" — תנועות המלאי של ההזמנה.
 */
export async function fixClosedReportCore(sql: Sql, plantId: string, tag = FIX_TAG_DEFAULT): Promise<FixReportRow[]> {
  const like = `%${tag.replace(/[%_]/g, "")}%`;
  const pallets = await sql<{ order_id: string; wo_no: string; order_no: string; order_code: string }>`
    select w.order_id, w.wo_no, o.order_no, coalesce(o.order_code, '') as order_code
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status = 'done' and w.legacy_shipped
      and exists (select 1 from pallets p where p.dest_wo_id = w.id)
      and exists (select 1 from movements m where m.work_order_id = w.id and m.kind = 'fix' and m.undone_at is null and (m.id like ${like} or m.summary like ${like}))
    order by w.wo_no
  `;
  const byOrder = new Map<string, { orderNo: string; orderCode: string; nos: string[] }>();
  for (const r of pallets) {
    const e = byOrder.get(r.order_id) ?? { orderNo: r.order_no, orderCode: r.order_code, nos: [] };
    e.nos.push(r.wo_no);
    byOrder.set(r.order_id, e);
  }
  const ids = [...byOrder.keys()];
  if (!ids.length) return [];
  const stock = await stockByOrder(plantId, ids, sql);
  const rows = ids.map((id) => {
    const e = byOrder.get(id)!;
    const s = stock.get(id) ?? { ready: 0, taken: 0 };
    return { ...reportRow({ orderNo: e.orderNo, orderCode: e.orderCode, pallets: e.nos.length, ready: s.ready, issued: s.taken }), orderId: id, palletNos: e.nos };
  });
  // רק מה שלא מתיישב (המוכן קטן ממה שהונפק, או משטח שסומן נשלח בלי תעודה כשיש הזמנה שלא הונפקה); קודם הגדולים
  return rows.filter((r) => r.hidden > 0 || r.issued === 0).sort((a, b) => b.hidden - a.hidden);
}

export const fixClosedReport = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ tag: str(obj(input).tag, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<FixReportRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      return fixClosedReportCore(await getSql(), member.plantId, data.tag.trim() || FIX_TAG_DEFAULT);
    });
  });
