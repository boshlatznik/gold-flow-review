/**
 * מחסן סופרמרקט, שלב ב׳ (בעלים 22.11.2026): המסך (`/ship?view=stock`), משיכות, תכנית מלאי, מיקום משטח, הצעות סיווג ו־CSV.
 * הכל למנהל (requireManager). הלוגיקה ב־stock-calloff.server.ts / stock-mode.server.ts (נטענים בתוך ה־handler: import דינמי, אחרת הבנייה נכשלת).
 * כל פעולה נרשמת ב־delivery_actions (logUserAction). אישור הצעה = setSupplyModeCore עם source 'suggestion' (אותם חסימות כמו המתג הידני).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, num, obj, requireManager, requireMember, requireRole, settle, str, type Result } from "./core";
import { setSupplyModeCore } from "./supply-mode";

type StockViewData = import("@/lib/mes/rules/stock-view").StockView;

const today = async () => (await import("@/lib/mes/rules/dates")).israelYmd();
const log = async (member: Parameters<(typeof import("@/lib/mes/delivery-actions.server"))["logUserAction"]>[1], action: string, input: unknown, ids: string[] = []) => {
  const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
  await logUserAction(await getSql(), member, action, input, ids);
};

export const stockView = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<StockViewData>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return (await import("@/lib/mes/stock-mode.server")).buildStockView(await getSql(), member.plantId, await today());
    });
  });

/** כמה שורות בלשונית: מספר לקוח+מק״ט בסופרמרקט ומספר ההצעות הממתינות (תג קטן) */
export const stockCounts = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  // hashOn: המפעל עובד עם חשבשבת (plantUsesHash) — הלשונית "חשבשבת" במסך התעודות רק אז. באותה קריאה שהמסך כבר עושה, בלי קריאה נוספת
  .handler(async ({ context }): Promise<Result<{ rows: number; suggestions: number; hashOn: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const rows = (await sql<{ n: number }>`select count(distinct customer || '|' || item_code)::int as n from orders where plant_id = ${member.plantId} and supply_mode = 'stock' and cancelled_at is null`)[0];
      const sug = (await sql<{ n: number }>`select count(*)::int as n from stock_mode_suggestions s join orders o on o.id = s.order_id where s.plant_id = ${member.plantId} and s.status = 'pending' and o.supply_mode = 'mto'`)[0];
      const { plantUsesHash } = await import("./delivery");
      return { rows: Number(rows?.n ?? 0), suggestions: Number(sug?.n ?? 0), hashOn: await plantUsesHash(sql, member.plantId) };
    });
  });

export const createCalloff = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { customer: str(o.customer, 200), itemCode: str(o.itemCode, 120), qty: Math.trunc(num(o.qty)), needBy: str(o.needBy, 10), customerRef: str(o.customerRef, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; collected: number; toCut: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (data.needBy && !/^\d{4}-\d{2}-\d{2}$/.test(data.needBy)) throw new MesError("תאריך נדרש לא תקין");
      const r = await (await import("@/lib/mes/stock-calloff.server")).createCalloffCore(member, data);
      await log(member, "createCalloff", { ...data, ...r }, [r.id]);
      return r;
    });
  });

/**
 * תעודה ישירה מהסופרמרקט (§7.6): בלי משיכה קודמת (למשל לקוח אסף). יוצרת משיכה אוטומטית source='note' על ההזמנה הזו בלבד (FIFO מהמשטחים שלה), ואז מפיקים את התעודה
 * במסך "ממתינות למשלוח" כרגיל: לכל יציאה יש רשומת משיכה.
 */
export const createDirectCalloff = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ orderId: str(obj(input).orderId, 80), qty: Math.trunc(num(obj(input).qty)) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; collected: number; toCut: number; jobNo: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const order = (await (await getSql())<{ customer: string; item_code: string; job_no: string; supply_mode: string }>`select customer, item_code, job_no, supply_mode from orders where id = ${data.orderId} and plant_id = ${member.plantId}`)[0];
      if (!order || order.supply_mode !== "stock") throw new MesError("ההזמנה לא בסופרמרקט");
      const made = await (await import("@/lib/mes/stock-calloff.server")).createCalloffCore(member, { customer: order.customer, itemCode: order.item_code, qty: data.qty, needBy: "", customerRef: "תעודה ישירה", source: "note", orderId: data.orderId });
      await log(member, "createCalloff", { orderId: data.orderId, qty: data.qty, source: "note", ...made }, [made.id]);
      return { ...made, jobNo: order.job_no };
    });
  });

export const cancelCalloff = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80), reason: str(obj(input).reason, 200) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<true>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      await (await import("@/lib/mes/stock-calloff.server")).cancelCalloffCore(member, data.id, data.reason);
      await log(member, "cancelCalloff", data, [data.id]);
      return true as const;
    });
  });

/** מיקום משטח מוגמר (טקסט חופשי עכשיו): מהטלפון, משטח → מיקום. גם בשם המשטח (woNo) */
export const setPalletLocation = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ woNo: str(obj(input).woNo, 80), place: str(obj(input).place, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ woNo: string; place: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin"); // מחסן / ייצור / אדמיניסטרציה (ובעלים)
      const sql = await getSql();
      const rows = await sql<{ id: string; order_id: string }>`
        update work_orders set fg_location = ${data.place}
        where plant_id = ${member.plantId} and wo_no = ${data.woNo} and status = 'released'
          and order_id in (select id from orders where plant_id = ${member.plantId} and supply_mode = 'stock')
        returning id, order_id
      `;
      if (!rows[0]) throw new MesError("המשטח לא נמצא בסופרמרקט");
      await log(member, "setPalletLocation", data, [rows[0].order_id]);
      return data;
    });
  });

export const saveStockProgram = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { customer: str(o.customer, 200), itemCode: str(o.itemCode, 120), minQty: Math.max(0, Math.trunc(num(o.minQty))), targetQty: Math.max(0, Math.trunc(num(o.targetQty))), leadDays: Math.min(365, Math.max(1, Math.trunc(num(o.leadDays, 14)))), active: o.active !== false };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<true>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.customer || !data.itemCode) throw new MesError("חסר לקוח או מק״ט");
      const sql = await getSql();
      await sql`
        insert into stock_programs (id, plant_id, customer, item_code, active, min_qty, target_qty, lead_days, created_by_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${data.customer}, ${data.itemCode}, ${data.active}, ${data.minQty}, ${data.targetQty}, ${data.leadDays}, ${member.displayName})
        on conflict (plant_id, customer, item_code) do update
          set active = excluded.active, min_qty = excluded.min_qty, target_qty = excluded.target_qty, lead_days = excluded.lead_days, updated_at = now()
      `;
      await log(member, "saveStockProgram", data);
      return true as const;
    });
  });

/** "חשב הצעות" (גם הלילה): לא משנה סיווג, רק כותב הצעות */
export const computeSuggestions = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ suggested: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin"); // הבעלים / עובדת המשרד (אדמיניסטרציה ובעלים)
      return (await import("@/lib/mes/stock-mode.server")).suggestStockMode(await getSql(), member.plantId, await today(), { manual: true });
    });
  });

/** אישור או דחייה של הצעה; customer = "אשר הכל ללקוח" (רק אישור). אישור = סיווג stock, עם אותן חסימות כמו המתג. הצעה שנחסמה נשארת פתוחה עם ההודעה */
export const decideSuggestions = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), customer: str(o.customer, 200), accept: o.accept === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ accepted: number; dismissed: number; blocked: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin"); // הבעלים / עובדת המשרד: אדמיניסטרציה ובעלים בלבד
      if (!data.id && !data.customer) throw new MesError("חסרה הצעה");
      const sql = await getSql();
      const list = await sql<{ id: string; order_id: string; job_no: string; batch: string }>`
        select s.id, s.order_id, o.job_no, s.batch from stock_mode_suggestions s join orders o on o.id = s.order_id
        where s.plant_id = ${member.plantId} and s.status = 'pending' and (${data.id !== ""} and s.id = ${data.id} or ${data.customer !== ""} and o.customer = ${data.customer})
      `;
      let accepted = 0;
      let dismissed = 0;
      const blocked: string[] = [];
      for (const s of list) {
        if (data.accept) {
          try {
            await setSupplyModeCore(member, s.order_id, "stock", "אישור הצעה", s.batch === "migration" ? "migration" : "suggestion");
          } catch (e) {
            if (e instanceof MesError) {
              blocked.push(`${s.job_no}: ${e.message}`);
              continue;
            }
            throw e;
          }
          accepted += 1;
        } else dismissed += 1;
        await sql`update stock_mode_suggestions set status = ${data.accept ? "accepted" : "dismissed"}, decided_by_name = ${member.displayName}, decided_at = now() where id = ${s.id}`;
      }
      await log(member, "decideSuggestions", { ...data, accepted, dismissed, blocked });
      return { accepted, dismissed, blocked };
    });
  });

/** CSV לספירת מלאי מוגמר ולסוכן */
export const stockCsvExport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ name: string; csv: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const day = await today();
      const server = await import("@/lib/mes/stock-mode.server");
      const view = await server.buildStockView(await getSql(), member.plantId, day);
      return { name: `supermarket-stock-${day}.csv`, csv: server.stockCsv(view.rows) };
    });
  });

/** החזרה בלחיצה אחת של כל מה שאושר מההצעה הראשונה (source 'migration') להזמנה רגילה (§13.5). בעלים בלבד; כל החזרה נרשמת */
export const revertMigration = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ reverted: number; blocked: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!(member.roles ?? []).includes("owner")) throw new MesError("ההחזרה הזו שמורה לבעלים");
      const sql = await getSql();
      const orders = await sql<{ id: string; job_no: string }>`select id, job_no from orders where plant_id = ${member.plantId} and supply_mode = 'stock' and supply_mode_source = 'migration' order by job_no`;
      let reverted = 0;
      const blocked: string[] = [];
      for (const o of orders) {
        try {
          const r = await setSupplyModeCore(member, o.id, "mto", "החזרת ההצעה הראשונה", "manual");
          if (r.changed) reverted += 1;
        } catch (e) {
          if (e instanceof MesError) blocked.push(`${o.job_no}: ${e.message}`);
          else throw e;
        }
      }
      await log(member, "revertMigration", { reverted, blocked });
      return { reverted, blocked };
    });
  });

/** הרשאת הבוט ליצור משיכות: scope נפרד "stock" (לא "plan"), מופעל בידי אדמיניסטרציה / בעלים */
export const stockBotScope = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ connected: boolean; on: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const row = (await (await getSql())<{ scopes: string[] }>`select scopes from logistics_bot where plant_id = ${member.plantId}`)[0];
      return { connected: Boolean(row), on: Boolean(row?.scopes?.includes("stock")) };
    });
  });

export const setStockBotScope = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ on: obj(input).on === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ on: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const row = (await sql<{ scopes: string[] }>`select scopes from logistics_bot where plant_id = ${member.plantId}`)[0];
      if (!row) throw new MesError("אין מפתח לבוט הלוגיסטיקה");
      const rest = (row.scopes ?? []).filter((s) => s !== "stock");
      const scopes = data.on ? [...rest, "stock"] : rest;
      await sql`update logistics_bot set scopes = ${JSON.stringify(scopes)}::jsonb where plant_id = ${member.plantId}`;
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      await logUserAction(sql, member, "setStockBotScope", data, [], { before: row.scopes ?? [], after: scopes });
      return { on: data.on };
    });
  });

/* ───── ייצור למלאי בלי הזמנה, ומשיכה מהזמנת לקוח (0304, הבעלים 24.11) ───── */

export type StockBalanceView = {
  rows: import("@/lib/mes/stock-build.server").StockBalanceRow[];
  /** הזמנות לקוח שמחכות לפתיחה (בלי פקע) ויש להן מלאי פנוי באותו לקוח+מק״ט — אפשר לספק אותן מהמלאי */
  waiting: { orderId: string; jobNo: string; orderNo: string; customer: string; itemCode: string; qty: number; fromStock: number; due: string }[];
};

export const stockBalanceView = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<StockBalanceView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const rows = await (await import("@/lib/mes/stock-build.server")).stockBalance(sql, member.plantId);
      const withFree = rows.filter((r) => r.free > 0);
      const keys = JSON.stringify(withFree.map((r) => `${r.customer}|${r.itemCode}`));
      const waiting = await sql<{ id: string; job_no: string; order_no: string; customer: string; item_code: string; qty_ordered: number; from_stock_qty: number; due_date: string | null }>`
        select o.id, o.job_no, o.order_no, o.customer, o.item_code, o.qty_ordered, o.from_stock_qty, o.due_date::text as due_date from orders o
        where o.plant_id = ${member.plantId} and o.kind = 'order' and o.supply_mode = 'mto' and o.cancelled_at is null and o.archived_at is null and not o.aux
          and coalesce(o.order_no, '') <> '' and o.from_stock_qty < o.qty_ordered
          and (o.customer || '|' || o.item_code) in (select jsonb_array_elements_text(${keys}::jsonb))
          and not exists (select 1 from work_orders w where w.order_id = o.id and w.status <> 'cancelled')
        order by o.due_date nulls last, o.job_no limit 200
      `;
      return {
        rows,
        waiting: waiting.map((w) => ({ orderId: w.id, jobNo: w.job_no, orderNo: w.order_no, customer: w.customer, itemCode: w.item_code, qty: Number(w.qty_ordered), fromStock: Number(w.from_stock_qty), due: String(w.due_date ?? "").slice(0, 10) })),
      };
    });
  });

export const createStockBuild = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { customer: str(o.customer, 200), itemCode: str(o.itemCode, 120), qty: Math.trunc(num(o.qty)), dueDate: str(o.dueDate, 10), note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; jobNo: string; orderCode: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return (await import("@/lib/mes/stock-build.server")).createStockBuildCore(member, data);
    });
  });

export const calloffForOrder = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const q = Math.trunc(num(o.qty));
    return { orderId: str(o.orderId, 80), qty: q > 0 ? q : undefined };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ calloffId: string; fromStock: number; toProduce: number; collected: number; toCut: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return (await import("@/lib/mes/stock-build.server")).calloffForOrderCore(member, data.orderId, data.qty);
    });
  });
