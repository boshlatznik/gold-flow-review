/**
 * PURCHASING-V2, קבלה בסריקה (docs/specs/purchasing-v2.md §5.6, CTO 1.12: סריקה בלבד בגרסה הזו): המחסנאי סורק את מספר ההזמנה
 * (QR / ברקוד) ואת התוויות של המשטחים, ומקבל מול ההזמנה — חלקי, עם פערים. כל משטח = שורה ב־purchase_receipt_pallets.
 *
 * • הקבלה עצמה היא הקבלה של חלק 5 (server/receive.server.ts receive): אותן עצירות (צילום תעודת הספק חובה, תעודה כפולה, כמות על שורה
 *   בלי יתרה), אותו מספור 26/K, אותה משימה למשרד על פער, ובלי שום כתיבה אוטומטית לחשבשבת.
 * • תווית → שורה בהזמנה: הזיכרון של הספק (purchase_note_memory, doc_key = label:<קוד>), ואם אין — מק״ט אצל הספק
 *   (purchase_supplier_items.supplier_code). תווית שלא מוכרת — האדם בוחר שורה, והקבלה מלמדת אותה.
 * • אחרי הקבלה: ח״צ / לוח (purchase_items.family = board) עולה במלאי הח״צ (board_moves), והדרישות של ההזמנה שלנו → "הגיע"
 *   כשהשורה התקבלה כולה.
 */
import type { Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError } from "@/lib/mes/api/core";
import type { OpenPo } from "@/modules/purchasing/rules/receipt";
import { labelKey, palletsToLines, readScan, usualQty, type ScannedPallet } from "@/modules/purchasing/rules/scan";
import { openOrders, receive } from "@/modules/purchasing/server/receive.server";
import { boardMove, closeReqTasks } from "@/modules/purchasing/server/requisitions.server";

const norm = (s: string) => s.replace(/\s+/g, "").toUpperCase();

export type ScanResult =
  | { kind: "po"; po: OpenPo }
  | { kind: "pallet"; lineId: number | null; qty: number | null; lot: string; label: string; known: boolean; candidates: number[] }
  | { kind: "unknown"; label: string };

/** כמות רגילה במשטח לכל שורה: מהמשטחים שנקלטו קודם אצל אותו ספק לאותו מק״ט */
async function usualFor(sql: Sql, plantId: string, supplierKey: string, itemKeys: string[]): Promise<Map<string, number>> {
  if (!itemKeys.length) return new Map();
  const rows = await sql.query<{ item_key: string; qty: string }>(
    `select l.item_key, p.qty from purchase_receipt_pallets p
       join purchase_receipts r on r.id = p.receipt_id and r.plant_id = p.plant_id
       join purchase_receipt_lines l on l.receipt_id = r.id and l.base_line_id::text = p.po_line_id
     where p.plant_id = $1 and upper(r.supplier_key) = upper($2) and l.item_key = any($3) order by p.scanned_at desc limit 400`,
    [plantId, supplierKey, itemKeys],
  );
  const by = new Map<string, number[]>();
  for (const r of rows) by.set(r.item_key, [...(by.get(r.item_key) ?? []), Number(r.qty)]);
  return new Map([...by.entries()].map(([k, v]) => [k, usualQty(v.slice(0, 20))!]));
}

/** מה שנסרק: הזמנה פתוחה, משטח של ההזמנה שנבחרה, או לא מוכר */
export async function resolveScan(sql: Sql, plantId: string, raw: string, ctx: { poNumber?: number; supplierKey?: string } = {}): Promise<ScanResult> {
  const r = readScan(raw);
  const { pos } = await openOrders(sql, plantId);
  if (r.poNumber !== null && !ctx.poNumber) {
    const po = pos.find((p) => p.number === r.poNumber);
    if (po) return { kind: "po", po };
  }
  const po = ctx.poNumber ? pos.find((p) => p.number === ctx.poNumber && (!ctx.supplierKey || norm(p.supplierKey) === norm(ctx.supplierKey))) : undefined;
  if (!po) return { kind: "unknown", label: r.code };
  if (!r.code) return { kind: "unknown", label: "" };
  const mem = (
    await sql<{ item_key: string }>`
      select item_key from purchase_note_memory where plant_id = ${plantId} and upper(supplier_key) = upper(${po.supplierKey}) and doc_key = ${labelKey(r.code)}
    `
  )[0];
  let itemKey = mem?.item_key ?? "";
  if (!itemKey) {
    const si = await sql<{ item_key: string; supplier_code: string }>`
      select item_key, supplier_code from purchase_supplier_items where plant_id = ${plantId} and upper(supplier_key) = upper(${po.supplierKey}) and supplier_code <> ''
    `;
    itemKey = si.find((x) => norm(x.supplier_code) === norm(r.code) || (r.gtin && norm(x.supplier_code) === norm(r.gtin)))?.item_key ?? "";
  }
  const open = po.lines.filter((l) => l.open > 0);
  const hit = itemKey ? open.find((l) => norm(l.itemKey) === norm(itemKey)) : undefined;
  const usual = await usualFor(sql, plantId, po.supplierKey, open.map((l) => l.itemKey));
  if (hit) return { kind: "pallet", lineId: hit.lineId, qty: r.qty ?? usual.get(hit.itemKey) ?? null, lot: r.lot, label: r.code, known: true, candidates: [hit.lineId] };
  // לא מוכר: שורה אחת פתוחה — היא ההצעה; כמה — האדם בוחר
  return { kind: "pallet", lineId: open.length === 1 ? open[0]!.lineId : null, qty: r.qty ?? (open.length === 1 ? (usual.get(open[0]!.itemKey) ?? null) : null), lot: r.lot, label: r.code, known: false, candidates: open.map((l) => l.lineId) };
}

export type ScanSubmit = { poNumber: number; supplierKey: string; pallets: ScannedPallet[]; noteNumber: string; photo: string; note: string };

export async function submitScan(sql: Sql, member: Member, input: ScanSubmit): Promise<{ id: string; number: number; warn: string[] }> {
  const { pos } = await openOrders(sql, member.plantId);
  const po = pos.find((p) => p.number === input.poNumber && norm(p.supplierKey) === norm(input.supplierKey));
  if (!po) throw new MesError("ההזמנה לא נמצאה ברשימת ההזמנות הפתוחות — רעננו ונסו שוב");
  const { lines, stop } = palletsToLines(input.pallets, po.lines.map((l) => l.lineId));
  if (stop.length) throw new MesError(stop.join(" · "));
  const done = await receive(sql, member, { poNumber: po.number, supplierKey: po.supplierKey, lines, noteNumber: input.noteNumber, photo: input.photo, note: input.note });
  for (const p of input.pallets) {
    const l = po.lines.find((x) => x.lineId === p.lineId)!;
    await sql`
      insert into purchase_receipt_pallets (id, plant_id, receipt_id, po_line_id, line_no, label_code, lot, qty, scanned_by, scanned_by_name)
      values (${crypto.randomUUID()}, ${member.plantId}, ${done.id}, ${String(p.lineId)}, ${l.line}, ${p.label.trim().slice(0, 80)}, ${p.lot.trim().slice(0, 40)}, ${p.qty}, ${member.userId}, ${member.displayName})
    `;
    // התווית → המק״ט, בזיכרון של הספק (הבא שסורק אותה מקבל את השורה לבד)
    if (p.label.trim()) {
      await sql`
        insert into purchase_note_memory (plant_id, supplier_key, doc_key, doc_text, item_key, item_name, hits, updated_by_name)
        values (${member.plantId}, ${po.supplierKey}, ${labelKey(p.label)}, ${p.label.trim().slice(0, 80)}, ${l.itemKey}, ${l.itemName}, 1, ${member.displayName})
        on conflict (plant_id, supplier_key, doc_key) do update set
          hits = case when purchase_note_memory.item_key = excluded.item_key then purchase_note_memory.hits + 1 else 0 end,
          corrections = purchase_note_memory.corrections + case when purchase_note_memory.item_key = excluded.item_key then 0 else 1 end,
          item_key = excluded.item_key, item_name = excluded.item_name, updated_at = now(), updated_by_name = excluded.updated_by_name
      `;
    }
  }
  await afterReceipt(sql, member, po, lines, done.id);
  return { id: done.id, number: done.number, warn: done.check.warn };
}

/** ח״צ למלאי הח״צ; הדרישות של ההזמנה שלנו → "הגיע" כשהשורה התקבלה כולה */
async function afterReceipt(sql: Sql, member: Member, po: OpenPo, lines: { lineId: number; qty: number }[], receiptId: string) {
  const by = { id: member.userId, name: member.displayName };
  for (const x of lines) {
    const l = po.lines.find((y) => y.lineId === x.lineId)!;
    const item = (await sql<{ family: string; material_key: string }>`select family, material_key from purchase_items where plant_id = ${member.plantId} and item_key = ${l.itemKey}`)[0];
    if (item?.family === "board" && item.material_key.startsWith("board|")) {
      try {
        await boardMove(sql, member.plantId, { kind: "receipt", key: item.material_key, sheets: x.qty, receiptId, note: `קבלה מהזמנה ${po.number}`, by });
      } catch (e) {
        console.error("[board-receipt]", e instanceof Error ? e.message : e);
      }
    }
    if (x.qty < l.open) continue;
    const reqs = await sql<{ id: string }>`
      update purchase_requisitions q set state = 'arrived', reason = 'התקבל במחסן', updated_at = now()
      from purchase_lines pl join purchase_orders o on o.id = pl.order_id
      where q.plant_id = ${member.plantId} and q.line_id = pl.id and q.state = 'ordered' and o.number = ${po.number} and upper(o.supplier_key) = upper(${po.supplierKey})
        and upper(pl.item_key) = upper(${l.itemKey})
      returning q.id
    `;
    for (const r of reqs) await closeReqTasks(sql, member.plantId, r.id);
  }
}

/** הבית של הקבלה בטלפון: ההזמנות הפתוחות (בלי מחירים), המאחרות קודם, עם הפקעות שמחכות להן */
export type ExpectedPo = OpenPo & { late: boolean; jobs: string[] };
export async function expectedPos(sql: Sql, plantId: string, today: string): Promise<ExpectedPo[]> {
  const { pos } = await openOrders(sql, plantId);
  const reqs = await sql<{ number: string; wo_no: string }>`
    select o.number::text as number, q.wo_no from purchase_requisitions q join purchase_orders o on o.id = q.order_id
    where q.plant_id = ${plantId} and q.state = 'ordered' and o.number is not null
  `;
  return pos
    .map((p) => ({ ...p, late: Boolean(p.due && p.due < today), jobs: [...new Set(reqs.filter((r) => Number(r.number) === p.number).map((r) => r.wo_no))] }))
    .sort((a, b) => Number(b.late) - Number(a.late) || (a.due ?? "9999").localeCompare(b.due ?? "9999"));
}

/**
 * The one app's queue (/api/app/action receive.scan, docs/specs/one-app-bridge.md §5.3), through the core socket lib/mes/app-receive-hook.ts:
 * the same people and the same receipt as the scan screen (keeperMember + submitScan in one transaction).
 */
export async function receiveForApp(member: Member, data: ScanSubmit): Promise<{ id: string; number: string; warn: string[] }> {
  const { requireModule } = await import("@/lib/mes/api/core");
  const { hasRole } = await import("@/lib/mes/rules/roles");
  const { hasGrant } = await import("@/modules/registry");
  requireModule(member, "purchasing");
  if (!(hasRole(member, "admin", "production") || hasGrant(member, "purchasing.receive"))) throw new MesError("קבלת סחורה — למחסנאי, לאדמיניסטרציה ולמנהל הייצור");
  const { withTransaction } = await import("@/lib/db");
  const { receiptNumberText } = await import("@/modules/purchasing/rules/receipt");
  const done = await withTransaction((tx) => submitScan(tx, member, data));
  return { id: done.id, number: receiptNumberText(done.number), warn: done.warn };
}
