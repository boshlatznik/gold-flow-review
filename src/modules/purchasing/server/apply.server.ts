/**
 * רכש, חלק 1 (בעלים 16.11.2026): הסוכן בשרת קורא הזמנות רכש ות.מ. רכש מחשבשבת (קריאה בלבד, hash-query "purchasing"),
 * וכאן זה נשמר ומעדכן את הבקשות ששויכו. שום דבר לא נכתב לחשבשבת ושום מייל לא יוצא לספק.
 *
 * מתי קוראים: כשמישהו פותח את "רכש היום" (api/purchasing.ts readPurchasing, מחכה לתשובה), ופעם בכמה שעות בשעות העבודה כשהסוכן פונה (refreshDue), בלי לחכות.
 * הקובץ הזה לא מייבא את hash-query.server (שמייבא אותו): בלי מעגל.
 * כל תשובה של "purchasing" — של אדם או של הבדיקה התקופתית — עוברת כאן (applyPurchasing), כך שמסך התחנה מראה "הגיע" גם בלי שמישהו פתח את המסך.
 *
 * חסר באספקה (בעלים 16.11: "אם הגיע פחות משהוזמן התראה לאדמיניסטרציה ולבעלים - ולמסך העובד שהזמין"): משימה לאדמיניסטרציה (הבעלים רואה הכל),
 * ומשימה לתחנה שביקשה. בלי מחיר ובלי ספק בטקסט: כל מנהל קורא משימות. הספק בהערת המנהל (admin_note), שרק בעלים ואדמיניסטרציה רואים.
 */
import { getSql, type Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { addDaysYmd, fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { shapeHashAnswer, type HashAnswers } from "@/lib/mes/rules/hash-query";
import { currencyOf } from "@/modules/purchasing/rules/order";
import {
  FINAL_STATUSES,
  STATUS_HE,
  isShortfall,
  missingQty,
  sameKey,
  statusFromLine,
  type InvoiceLineRead,
  type PurchaseLine,
  type ReceiptLineRead,
  type RequestStatus,
} from "@/modules/purchasing/rules/status";
import { addWorkdays } from "@/lib/mes/rules/tasks";

/** כמה אחורה קוראים הזמנות (שורה שעוד פתוחה נקראת עד שנה אחורה, בסוכן) */
export const PURCHASING_DAYS = 60;
/** מי ששאל כשאף אדם לא שאל: הבדיקה התקופתית */
export const SYSTEM_ASKER = "system:purchasing";
/** בדיקה תקופתית: לא יותר מפעם בזמן הזה, ורק בשעות העבודה */
const REFRESH_EVERY_MS = 3 * 60 * 60 * 1000;
const REFRESH_HOURS: [number, number] = [6, 20];

const why = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300);
const qtyText = (n: number) => Number(n).toLocaleString("he-IL", { maximumFractionDigits: 3 });

export function purchasingFrom(today = israelYmd(), days = PURCHASING_DAYS): string {
  return addDaysYmd(today, -days);
}

/** התשובה הגיעה לבקשה שאף אחד לא מחכה לה (הבדיקה התקופתית): נשמרת ומעדכנת. תקלה כאן לא נוגעת בסוכן */
export async function applyPurchasingAnswer(plantId: string, data: unknown): Promise<void> {
  try {
    const params = { kind: "purchasing", from: purchasingFrom() } as const;
    const { lines, receipts, invoices } = shapeHashAnswer(params, data, israelYmd()) as HashAnswers["purchasing"];
    await applyPurchasing(plantId, lines, { at: new Date().toISOString(), receipts, invoices });
  } catch (e) {
    console.error("[purchasing]", why(e));
  }
}

const lastCheck = new Map<string, number>();
let forcedNow: number | null = null;
/** לבדיקות: השעון של הבדיקה התקופתית (null — השעה האמיתית) */
export function useRefreshClock(now: number | null) {
  forcedNow = now;
  lastCheck.clear();
}

/**
 * הסוכן פנה (/next): אם עברו כמה שעות מהקריאה האחרונה ואנחנו בשעות העבודה — בקשה ברקע. בדיקה אחת בכמה דקות לכל מופע,
 * כדי לא להוסיף קריאה לזיכרון הזמני בכל פנייה של הסוכן.
 */
export async function refreshDue(plantId: string, now = forcedNow ?? Date.now()): Promise<boolean> {
  const last = lastCheck.get(plantId) ?? 0;
  if (now - last < 10 * 60 * 1000) return false;
  lastCheck.set(plantId, now);
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", hour12: false }).format(new Date(now)));
  if (hour < REFRESH_HOURS[0] || hour >= REFRESH_HOURS[1]) return false;
  const sql = await getSql();
  const row = (await sql<{ at: string | null; any: boolean; on: boolean }>`
    select (select s.at::text from purchase_snapshot s where s.plant_id = ${plantId}) as at,
           exists (select 1 from plant_modules pm where pm.plant_id = ${plantId} and pm.module_id = 'purchasing' and pm.enabled) as on,
           exists (select 1 from material_requests r where r.plant_id = ${plantId} and r.status not in ('arrived', 'short', 'not_needed')) as any
  `)[0];
  // המודול כבוי: שום קריאה ברקע (src/modules/registry.ts)
  if (!row?.on || !row.any) return false;
  return !row.at || now - new Date(row.at).getTime() >= REFRESH_EVERY_MS;
}

export type LinkedRow = {
  id: string;
  center_id: string;
  name: string;
  status: string;
  po_line_id: string | number;
  created_at: string;
  requested_by_name: string;
};

/**
 * שומר את הרשימה ומעדכן כל בקשה ששויכה לשורה שנמצאה בה: מספר, צפי, כמה הוזמן וכמה נקלט, והסטטוס. שינוי סטטוס נרשם ביומן.
 * שורה שלא חזרה (הזמנה ישנה שנסגרה מזמן, או שבוטלה) — הבקשה נשארת כמו שהיא: לא ממציאים "הגיע" או "חסר".
 */
export async function applyPurchasing(
  plantId: string,
  lines: PurchaseLine[],
  opts: { at: string; sql?: Sql; receipts?: ReceiptLineRead[]; invoices?: InvoiceLineRead[] },
): Promise<{ changed: number }> {
  const sql = opts.sql ?? (await getSql());
  // ת.מ. רכש וחשבוניות רכש נשמרים עם השורות: התאמת חשבונית ספק לתעודות (חלק 6) קוראת מכאן
  await sql`
    insert into purchase_snapshot (plant_id, at, lines, receipts, invoices)
    values (${plantId}, ${opts.at}::timestamptz, ${JSON.stringify(lines)}::jsonb, ${JSON.stringify(opts.receipts ?? [])}::jsonb, ${JSON.stringify(opts.invoices ?? [])}::jsonb)
    on conflict (plant_id) do update set at = excluded.at, lines = excluded.lines, receipts = excluded.receipts, invoices = excluded.invoices
  `;
  // PURCHASING-V2: הפריטים של כל ספק — מחיר, תאריך והזמנה אחרונה מהקריאה (מה שאדם קבע לא נדרס). תקלה כאן לא עוצרת את הקריאה
  try {
    await (await import("@/modules/purchasing/server/suppliers.server")).seedSupplierItems(sql, plantId, lines);
  } catch (e) {
    console.error("[supplier-items-seed]", e instanceof Error ? e.message : e);
  }
  // קבלות של המחסנאי קודם: מה שכבר נקלט בחשבשבת יוצא מ"ממתין", ומה שעוד לא — נספר בשורה, כדי שבקשה שהגיעה חלקית לא תחזור ל"הוזמן"
  let changed = await verifyReceipts(sql, plantId, opts.receipts ?? []);
  changed += await (await import("@/modules/purchasing/server/invoices.server")).verifyInvoices(sql, plantId, opts.invoices ?? []);
  changed += await closuresDone(sql, plantId, lines);
  const pending = await pendingByLine(sql, plantId);
  // יתרה שנסגרה באישור (חלק 6): השורה סגורה אצלנו גם לפני שהמשרד סגר אותה בחשבשבת — הבקשה "הגיע פחות"
  const byId = new Map(withClosures(withPending(lines, pending), await closedLines(sql, plantId)).map((l) => [l.lineId, l]));
  const linked = await sql<LinkedRow>`
    select r.id, r.center_id, m.name, r.status, r.po_line_id, r.created_at::text as created_at, r.requested_by_name
    from material_requests r join station_materials m on m.id = r.material_id
    where r.plant_id = ${plantId} and r.po_line_id is not null and r.status not in ('arrived', 'short', 'not_needed')
  `;
  for (const r of linked) {
    const line = byId.get(Number(r.po_line_id));
    if (line && (await applyLine(sql, plantId, r, line, HASH_BY))) changed++;
  }
  changed += await verifyOrders(sql, plantId, lines);
  return { changed };
}

/** חלק 5: קבלות שלנו (מאושרות) שעוד לא נמצאו בחשבשבת — כמה מכל שורה בהזמנה כבר הגיע אצלנו */
export async function pendingByLine(sql: Sql, plantId: string): Promise<Map<number, number>> {
  const rows = await sql<{ base_line_id: number | string; qty: number | string }>`
    select l.base_line_id, sum(l.qty) as qty from purchase_receipt_lines l join purchase_receipts r on r.id = l.receipt_id
    where l.plant_id = ${plantId} and r.status = 'approved' and r.hash_state not in ('verified', 'mismatch')
    group by l.base_line_id
  `;
  return new Map(rows.map((r) => [Number(r.base_line_id), Number(r.qty)]));
}

/** חלק 6: שורות הזמנה שהיתרה שלהן נסגרה באישור (ממתין לסגירה בחשבשבת או כבר נסגר) */
export async function closedLines(sql: Sql, plantId: string): Promise<Set<number>> {
  const rows = await sql<{ base_line_id: number | string }>`select base_line_id from purchase_closures where plant_id = ${plantId} and status in ('approved', 'done')`;
  return new Set(rows.map((r) => Number(r.base_line_id)));
}

/** שורה שהיתרה שלה נסגרה: אין מה לקבל, והיתרה נספרת כ"נסגר" (lineState → "הגיע פחות") */
export function withClosures(lines: PurchaseLine[], closed: Set<number>): PurchaseLine[] {
  if (!closed.size) return lines;
  return lines.map((l) => (closed.has(l.lineId) && l.open > 0 ? { ...l, closed: l.closed + l.open, open: 0 } : l));
}

/** סגירה שאושרה, והקריאה מחשבשבת רואה שהשורה נסגרה שם (כמות שנסגרה / מסמך סגור / אין יתרה) → done */
async function closuresDone(sql: Sql, plantId: string, lines: PurchaseLine[]): Promise<number> {
  const open = await sql<{ id: string; base_line_id: number | string }>`select id, base_line_id from purchase_closures where plant_id = ${plantId} and status = 'approved'`;
  let changed = 0;
  for (const c of open) {
    const l = lines.find((x) => x.lineId === Number(c.base_line_id));
    if (!l || !(l.closed > 0 || l.docClosed || l.open <= 0)) continue;
    await sql`update purchase_closures set status = 'done', done_at = now() where id = ${c.id} and plant_id = ${plantId}`;
    changed++;
  }
  return changed;
}

/** השורות מחשבשבת + מה שהמחסנאי קיבל ועוד לא נקלט שם */
export function withPending(lines: PurchaseLine[], pending: Map<number, number>): PurchaseLine[] {
  if (!pending.size) return lines;
  return lines.map((l) => {
    const p = pending.get(l.lineId) ?? 0;
    return p ? { ...l, open: Math.max(0, l.open - p), received: l.received + p } : l;
  });
}

/**
 * חלק 5: קבלה של GOLD FLOW (המחסנאי) שנקלטה בחשבשבת — לפי המספר שלנו והספק; שורה מול שורה לפי השורה בהזמנה (BaseMoveID) והכמות:
 * "מאומת" או "פער". קבלה שלא חזרה בקריאה (עוד לא נקלטה, או רק למאגר הזמני) — נשארת כמו שהיא.
 */
async function verifyReceipts(sql: Sql, plantId: string, receipts: ReceiptLineRead[]): Promise<number> {
  if (!receipts.length) return 0;
  const ours = await sql<{ id: string; number: number | string; supplier_key: string; hash_state: string; hash_diff: string }>`
    select id, number, supplier_key, hash_state, hash_diff from purchase_receipts where plant_id = ${plantId} and status = 'approved'
  `;
  let changed = 0;
  for (const o of ours) {
    const hits = receipts.filter((r) => r.number === Number(o.number) && sameKey(r.accountKey, o.supplier_key));
    if (!hits.length) continue;
    const lines = await sql<{ base_line_id: number | string; item_key: string; qty: number | string }>`
      select base_line_id, item_key, qty from purchase_receipt_lines where receipt_id = ${o.id} and plant_id = ${plantId} order by line_no
    `;
    const diffs: string[] = [];
    if (hits.length !== lines.length) diffs.push(`${hits.length} שורות בחשבשבת מול ${lines.length} אצלנו`);
    for (const l of lines) {
      const h = hits.find((x) => x.baseId === Number(l.base_line_id));
      if (!h) diffs.push(`${l.item_key}: לא נמצאה שורה על ההזמנה`);
      else if (Math.abs(h.qty - Number(l.qty)) >= 0.0005) diffs.push(`${l.item_key}: ${h.qty} בחשבשבת, ${Number(l.qty)} אצלנו`);
    }
    const state = diffs.length ? "mismatch" : "verified";
    const diff = diffs.join(" · ").slice(0, 1000);
    if (state === o.hash_state && diff === o.hash_diff) continue;
    await sql`update purchase_receipts set hash_state = ${state}, hash_diff = ${diff}, hash_doc_id = ${hits[0]!.docId}, hash_checked_at = now() where id = ${o.id} and plant_id = ${plantId}`;
    // שורת ה־ת.מ. בחשבשבת לכל שורה שלנו — הבסיס לחשבונית ספק שמקושרת לתעודה (שורות 61/55)
    for (const l of lines) {
      const h = hits.find((x) => x.baseId === Number(l.base_line_id));
      if (h) await sql`update purchase_receipt_lines set hash_line_id = ${h.lineId} where receipt_id = ${o.id} and plant_id = ${plantId} and base_line_id = ${l.base_line_id}`;
    }
    changed++;
  }
  return changed;
}

/**
 * חלק 3: הזמנה של GOLD FLOW שנקלטה בחשבשבת — נמצאת לפי המספר שלנו (DocNumber) והספק, משווים שורה מול שורה (מק"ט, כמות, מחיר, מטבע):
 * "מאומת" או "פער" עם מה שונה. הבקשות של ההזמנה משויכות לשורות האמיתיות לבד, ומשם הסטטוס ממשיך מחשבשבת (חלק 1).
 * הזמנה שלא חזרה בקריאה (נקלטה רק למאגר הזמני, או עוד לא) — נשארת כמו שהיא.
 */
export async function verifyOrders(sql: Sql, plantId: string, lines: PurchaseLine[]): Promise<number> {
  const orders = await sql<{ id: string; number: number | string; supplier_key: string; hash_state: string; hash_diff: string }>`
    select id, number, supplier_key, hash_state, hash_diff from purchase_orders
    where plant_id = ${plantId} and status = 'approved' and number is not null
  `;
  let changed = 0;
  for (const o of orders) {
    const number = Number(o.number);
    const hits = lines.filter((l) => l.number === number && sameKey(l.accountKey, o.supplier_key)).sort((a, b) => a.line - b.line || a.lineId - b.lineId);
    if (!hits.length) continue;
    const ours = await sql<{ line_no: number; item_key: string; qty: number | string; price: number | string; currency: string; request_id: string | null }>`
      select line_no, item_key, qty, price, currency, request_id from purchase_lines where order_id = ${o.id} and plant_id = ${plantId} order by line_no
    `;
    // נשלחה דרך הסוכן בשקלים (מטבע חוץ הומר בשער שביומן): משווים למחיר שנשלח
    const sent = (await sql<{ detail: { rates?: Record<string, number> } }>`
      select detail from purchase_order_events where order_id = ${o.id} and plant_id = ${plantId} and action = 'hash-sent' order by at desc, id desc limit 1
    `)[0]?.detail;
    const sentRates = (typeof sent === "string" ? (JSON.parse(sent) as { rates?: Record<string, number> }) : sent)?.rates ?? {};
    const asSent = (l: { item_key: string; qty: number | string; price: number | string; currency: string }) => {
      const rate = sentRates[l.currency];
      return rate && l.currency !== 'ש"ח'
        ? { itemKey: l.item_key, qty: Number(l.qty), price: Math.round(Number(l.price) * rate * 1000) / 1000, currency: 'ש"ח' }
        : { itemKey: l.item_key, qty: Number(l.qty), price: Number(l.price), currency: l.currency };
    };
    const diffs = compareLines(ours.map(asSent), hits);
    const state = diffs.length ? "mismatch" : "verified";
    const diff = diffs.join(" · ").slice(0, 1000);
    await sql`update purchase_orders set hash_state = ${state}, hash_diff = ${diff}, hash_doc_id = ${hits[0]!.docId}, hash_checked_at = now() where id = ${o.id} and plant_id = ${plantId}`;
    if (state !== o.hash_state || diff !== o.hash_diff) {
      changed++;
      await sql`
        insert into purchase_order_events (plant_id, order_id, by_id, by_name, action, detail)
        values (${plantId}, ${o.id}, null, ${HASH_BY.name}, ${state === "verified" ? "hash-verified" : "hash-mismatch"}, ${JSON.stringify({ doc: hits[0]!.docId, diff })}::jsonb)
      `;
    }
    // הבקשות → השורות האמיתיות (אותו מק"ט, לפי הסדר)
    const used = new Set<number>();
    for (const l of ours) {
      if (!l.request_id) continue;
      const hit = hits.find((h) => !used.has(h.lineId) && sameKey(h.itemKey, l.item_key));
      if (!hit) continue;
      used.add(hit.lineId);
      const r = (
        await sql<Omit<LinkedRow, "po_line_id"> & { po_line_id: string | number | null }>`
          select r.id, r.center_id, m.name, r.status, r.created_at::text as created_at, r.requested_by_name, r.po_line_id
          from material_requests r join station_materials m on m.id = r.material_id where r.id = ${l.request_id} and r.plant_id = ${plantId}
        `
      )[0];
      if (!r || r.po_line_id !== null || r.status === "not_needed") continue;
      await logEvent(sql, plantId, r.id, HASH_BY, "link", { line: hit.lineId, number: hit.number, itemKey: hit.itemKey, auto: true });
      if (await applyLine(sql, plantId, r, hit, HASH_BY)) changed++;
    }
  }
  return changed;
}

/** שורה מול שורה: מה שונה בין מה ששלחנו למה שנמצא בחשבשבת */
export function compareLines(ours: { itemKey: string; qty: number; price: number; currency: string }[], hash: PurchaseLine[]): string[] {
  const out: string[] = [];
  const close = (a: number, b: number) => Math.abs(a - b) < 0.0005;
  if (ours.length !== hash.length) out.push(`${hash.length} שורות בחשבשבת מול ${ours.length} אצלנו`);
  ours.forEach((l, i) => {
    const h = hash[i];
    if (!h) return;
    const n = i + 1;
    if (!sameKey(l.itemKey, h.itemKey)) out.push(`שורה ${n}: מק"ט ${h.itemKey} בחשבשבת, ${l.itemKey} אצלנו`);
    if (!close(l.qty, h.qty)) out.push(`שורה ${n}: כמות ${h.qty} בחשבשבת, ${l.qty} אצלנו`);
    if (!close(l.price, h.price)) out.push(`שורה ${n}: מחיר ${h.price} בחשבשבת, ${l.price} אצלנו`);
    if (h.currency && currencyOf(h.currency) !== l.currency) out.push(`שורה ${n}: מטבע ${h.currency} בחשבשבת, ${l.currency} אצלנו`);
  });
  return out;
}

export const HASH_BY = { id: null, name: "חשבשבת" } as const;

/**
 * שורת ההזמנה → הבקשה: מספר, צפי, כמויות, וסטטוס כשהשתנה (ביומן). נכנסים לחוסר — משימות לאדמיניסטרציה ולתחנה. הגיע הכל — המשימות נסגרות.
 * true כשהסטטוס השתנה.
 */
export async function applyLine(sql: Sql, plantId: string, r: Omit<LinkedRow, "po_line_id">, line: PurchaseLine, by: { id: string | null; name: string }): Promise<boolean> {
  const next = statusFromLine(line, r.created_at.slice(0, 10));
  await sql`
    update material_requests set po_line_id = ${line.lineId}, po_number = ${line.number}, po_doc_id = ${line.docId}, po_date = ${line.date}::date, po_due = ${line.due}::date,
      po_qty = ${line.qty}, po_received = ${line.received}
    where id = ${r.id} and plant_id = ${plantId}
  `;
  if (next === r.status) return false;
  await setStatus(sql, plantId, r.id, next, by, "", { from: r.status, line: line.lineId, number: line.number, received: line.received, qty: line.qty });
  if (isShortfall(next) && !isShortfall(r.status as RequestStatus)) await shortfallTasks(sql, plantId, r, line, next);
  if (next === "arrived") await closeShortfallTasks(sql, plantId, r.id);
  return true;
}

/** שינוי סטטוס + שורה ביומן. by.id ריק: חשבשבת (הסטטוס מתעדכן מהקריאה) */
export async function setStatus(
  sql: Sql,
  plantId: string,
  requestId: string,
  status: RequestStatus,
  by: { id: string | null; name: string },
  note: string,
  detail: Record<string, unknown>,
): Promise<void> {
  await sql`
    update material_requests set status = ${status}, status_at = now(), status_by = ${by.id}, status_by_name = ${by.name}, status_note = ${note}
    where id = ${requestId} and plant_id = ${plantId}
  `;
  await logEvent(sql, plantId, requestId, by, `status:${status}`, { ...detail, note });
}

export async function logEvent(sql: Sql, plantId: string, requestId: string, by: { id: string | null; name: string }, action: string, detail: Record<string, unknown>) {
  await sql`
    insert into material_request_events (plant_id, request_id, by_id, by_name, action, detail)
    values (${plantId}, ${requestId}, ${by.id}, ${by.name}, ${action}, ${JSON.stringify(detail)}::jsonb)
  `;
}

const shortId = (requestId: string) => `purchase-short-${requestId}`;
const shortStationId = (requestId: string) => `purchase-short-st-${requestId}`;

async function shortfallTasks(sql: Sql, plantId: string, r: Omit<LinkedRow, "po_line_id">, line: PurchaseLine, status: RequestStatus) {
  try {
    const center = centerName(r.center_id);
    const got = `${qtyText(line.received)} מתוך ${qtyText(line.qty)}`;
    const head = status === "short" ? "הגיע פחות מההזמנה" : "הגיע חלקית";
    const title = `חסר באספקה · ${r.name} · ${got} · הזמנה ${line.number}`.slice(0, 200);
    const description = [
      `${head}: ${got} (חסרים ${qtyText(missingQty(line))})`,
      `חומר: ${r.name}`,
      `תחנה: ${center}`,
      `ביקש: ${r.requested_by_name || "—"}`,
      `הזמנת רכש: ${line.number}${line.date ? ` מ־${fmtDate(line.date)}` : ""}`,
      status === "short" ? "היתרה בהזמנה נסגרה בחשבשבת." : "השאר עוד פתוח בהזמנה.",
      "מסך: רכש היום.",
    ].join("\n");
    const adminNote = `ספק: ${line.accountName || line.accountKey}`;
    const due = addWorkdays(israelYmd(), 0, isBusinessDay);
    const rows = [
      { id: shortId(r.id), role: "admin", description, note: adminNote },
      // מסך העובד שביקש: בלי ספק
      { id: shortStationId(r.id), role: `center:${r.center_id}`, description: description.split("\n").filter((x) => !x.startsWith("מסך:")).join("\n"), note: "" },
    ];
    for (const t of rows) {
      const added = await sql<{ inserted: boolean }>`
        insert into tasks (id, plant_id, title, description, admin_note, status, priority, assignee_role, start_date, due_date, center_id, created_by, created_by_name)
        values (${t.id}, ${plantId}, ${title}, ${t.description}, ${t.note}, 'todo', 'high', ${t.role}, ${due}::date, ${due}::date, ${r.center_id}, '', 'חשבשבת')
        on conflict (id) do update set title = excluded.title, description = excluded.description, admin_note = excluded.admin_note, status = 'todo', updated_at = now()
        returning (xmax = 0) as inserted
      `;
      // בפעמון כבר היום. משימה שחוזרת (הגיע, ושוב חסר) — בלי תזכורת כפולה
      if (added[0]?.inserted) await sql`insert into task_reminders (id, plant_id, task_id, remind_days_before) values (${crypto.randomUUID()}, ${plantId}, ${t.id}, 0)`;
    }
  } catch (e) {
    console.error("[purchase-short]", why(e));
  }
}

export async function closeShortfallTasks(sql: Sql, plantId: string, requestId: string) {
  await sql`update tasks set status = 'done', updated_at = now() where plant_id = ${plantId} and id in (${shortId(requestId)}, ${shortStationId(requestId)}) and status <> 'done'`;
}

export const statusHe = (s: RequestStatus) => STATUS_HE[s];
export const isFinal = (s: RequestStatus) => FINAL_STATUSES.includes(s);
