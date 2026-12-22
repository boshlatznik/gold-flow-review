/**
 * מודול הרכש, חלק 6: סגירת יתרה באישור (הספק לא ישלים). בקשה מהמחסנאי / מהמשרד → אישור בעלים או אדמיניסטרציה
 * (בקשה של אחד מהם — מאושרת מיד). מאושר: השורה יוצאת מרשימת המחסנאי, הבקשות של התחנה "הגיע פחות" (סופי),
 * ומשימה למשרד לסגור את היתרה בחשבשבת ידנית — אין לזה קוד בקובץ. הקריאה החוזרת רואה שנסגרה שם → done.
 */
import type { Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError } from "@/lib/mes/api/core";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { israelYmd } from "@/lib/mes/rules/dates";
import { hasRole } from "@/lib/mes/rules/roles";
import { addWorkdays } from "@/lib/mes/rules/tasks";
import { applyLine, closedLines, logEvent, pendingByLine, withClosures, withPending } from "@/modules/purchasing/server/apply.server";
import { snapshotLines } from "@/modules/purchasing/server/receive.server";

const qtyText = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });

export type ClosureRow = {
  id: string;
  baseLineId: number;
  poNumber: number | null;
  supplierKey: string;
  supplierName: string;
  itemKey: string;
  itemName: string;
  openQty: number;
  reason: string;
  status: "pending" | "approved" | "rejected" | "done";
  by: string;
  at: string;
  decidedBy: string;
};

export async function listClosures(sql: Sql, plantId: string, days = 30): Promise<ClosureRow[]> {
  const rows = await sql<{
    id: string;
    base_line_id: number | string;
    po_number: number | string | null;
    supplier_key: string;
    supplier_name: string;
    item_key: string;
    item_name: string;
    open_qty: number | string;
    reason: string;
    status: ClosureRow["status"];
    requested_by_name: string;
    requested_at: string;
    decided_by_name: string;
  }>`
    select id, base_line_id, po_number, supplier_key, supplier_name, item_key, item_name, open_qty, reason, status, requested_by_name,
      requested_at::text as requested_at, decided_by_name
    from purchase_closures where plant_id = ${plantId} and (status in ('pending', 'approved') or requested_at >= now() - make_interval(days => ${days}))
    order by (status = 'pending') desc, requested_at desc limit 100
  `;
  return rows.map((r) => ({
    id: r.id,
    baseLineId: Number(r.base_line_id),
    poNumber: r.po_number === null ? null : Number(r.po_number),
    supplierKey: r.supplier_key,
    supplierName: r.supplier_name,
    itemKey: r.item_key,
    itemName: r.item_name,
    openQty: Number(r.open_qty),
    reason: r.reason,
    status: r.status,
    by: r.requested_by_name,
    at: r.requested_at,
    decidedBy: r.decided_by_name,
  }));
}

async function currentLines(sql: Sql, plantId: string) {
  const snap = await snapshotLines(sql, plantId);
  return withClosures(withPending(snap.lines, await pendingByLine(sql, plantId)), await closedLines(sql, plantId));
}

/** בקשה לסגור את היתרה בשורה. מהקריאה האחרונה (לא ממה שהדפדפן שלח); בעלים / אדמיניסטרציה — מאושרת מיד */
export async function requestClosure(sql: Sql, member: Member, input: { baseLineId: number; reason: string }): Promise<{ id: string; status: ClosureRow["status"] }> {
  const l = (await currentLines(sql, member.plantId)).find((x) => x.lineId === input.baseLineId);
  if (!l) throw new MesError("השורה לא נמצאה בהזמנות מחשבשבת — רעננו ונסו שוב");
  if (!(l.open > 0)) throw new MesError("אין יתרה פתוחה בשורה");
  const twin = (await sql<{ id: string }>`select id from purchase_closures where plant_id = ${member.plantId} and base_line_id = ${l.lineId} and status in ('pending', 'approved')`)[0];
  if (twin) throw new MesError("כבר יש בקשה לסגור את היתרה בשורה הזו");
  const id = crypto.randomUUID();
  await sql`
    insert into purchase_closures (id, plant_id, base_line_id, po_number, supplier_key, supplier_name, item_key, item_name, open_qty, reason, requested_by, requested_by_name)
    values (${id}, ${member.plantId}, ${l.lineId}, ${l.number}, ${l.accountKey}, ${l.accountName}, ${l.itemKey}, ${l.itemName}, ${l.open}, ${input.reason.trim().slice(0, 300)},
      ${member.userId}, ${member.displayName})
  `;
  if (hasRole(member, "admin")) {
    await decideClosure(sql, member, id, true);
    return { id, status: "approved" };
  }
  await task(sql, member, `purchase-close-ask-${id}`, `לאשר סגירת יתרה · הזמנה ${l.number} · ${l.itemKey}`, [
    `${member.displayName}: בקשה לסגור את היתרה (${qtyText(l.open)}) בהזמנה ${l.number} של ${l.accountName || l.accountKey}, ${l.itemKey} ${l.itemName}.`,
    input.reason.trim() ? `סיבה: ${input.reason.trim()}` : "",
    "מסך: רכש היום ← סגירת יתרה.",
  ]);
  return { id, status: "pending" };
}

export async function decideClosure(sql: Sql, member: Member, id: string, approve: boolean): Promise<void> {
  const c = (
    await sql<{
      status: string;
      base_line_id: number | string;
      po_number: number | string | null;
      item_key: string;
      item_name: string;
      open_qty: number | string;
      supplier_name: string;
      supplier_key: string;
    }>`
      select status, base_line_id, po_number, item_key, item_name, open_qty, supplier_name, supplier_key from purchase_closures where id = ${id} and plant_id = ${member.plantId}
    `
  )[0];
  if (!c) throw new MesError("הבקשה לא נמצאה");
  if (c.status !== "pending") throw new MesError("כבר הוחלט על הבקשה");
  await sql`
    update purchase_closures set status = ${approve ? "approved" : "rejected"}, decided_by_name = ${member.displayName}, decided_at = now() where id = ${id} and plant_id = ${member.plantId}
  `;
  await sql`update tasks set status = 'done' where id = ${`purchase-close-ask-${id}`} and plant_id = ${member.plantId} and status <> 'done'`;
  if (!approve) return;
  // הבקשות של התחנה על השורה: עכשיו, מהשורה הסגורה (הגיע פחות)
  const line = (await currentLines(sql, member.plantId)).find((x) => x.lineId === Number(c.base_line_id));
  if (line) {
    const reqs = await sql<{ id: string; center_id: string; name: string; status: string; created_at: string; requested_by_name: string }>`
      select r.id, r.center_id, m.name, r.status, r.created_at::text as created_at, r.requested_by_name
      from material_requests r join station_materials m on m.id = r.material_id
      where r.plant_id = ${member.plantId} and r.po_line_id = ${line.lineId} and r.status not in ('arrived', 'short', 'not_needed')
    `;
    for (const r of reqs) {
      await logEvent(sql, member.plantId, r.id, { id: member.userId, name: member.displayName }, "close-rest", { line: line.lineId, open: Number(c.open_qty) });
      await applyLine(sql, member.plantId, r, line, { id: member.userId, name: member.displayName });
    }
  }
  const received = line ? line.received : 0;
  await task(sql, member, `purchase-close-${id}`, `חשבשבת: לסגור יתרה · הזמנה ${c.po_number ?? "—"} · ${c.item_key}`, [
    `אושר לסגור את היתרה (${qtyText(Number(c.open_qty))}) בהזמנה ${c.po_number ?? "—"} של ${c.supplier_name || c.supplier_key}, ${c.item_key} ${c.item_name}. אישר/ה: ${member.displayName}.`,
    `בחשבשבת, בדרך שבה המשרד סוגר יתרה — למשל פ. נוספות ← שינוי הזמנות / הצעות מחיר ← ההזמנה ${c.po_number ?? ""} ← בשורה של ${c.item_key} להקטין את הכמות ל־${qtyText(received)} ← הפקה (לא "הפקה לדוא"ל").`,
    'GOLD FLOW יראה בקריאה הבאה שהיתרה נסגרה ויסמן "נסגר בחשבשבת".',
  ]);
}

async function task(sql: Sql, member: Member, id: string, title: string, lines: string[]) {
  try {
    const due = addWorkdays(israelYmd(), 0, isBusinessDay);
    await sql`
      insert into tasks (id, plant_id, title, description, admin_note, status, priority, assignee_role, start_date, due_date, created_by, created_by_name)
      values (${id}, ${member.plantId}, ${title.slice(0, 200)}, ${lines.filter(Boolean).join("\n")}, '', 'todo', 'high', 'admin', ${due}::date, ${due}::date, ${member.userId}, ${member.displayName})
      on conflict (id) do nothing
    `;
  } catch (e) {
    console.error("[purchase-closure-task]", e instanceof Error ? e.message : e);
  }
}
