/**
 * מודול הרכש, חלק 2: הזמנת רכש ב־GOLD FLOW — טיוטה, שמירה, אישור, ביטול. בעלים ואדמיניסטרציה בלבד (מחירים).
 * עדיין בלי השפעה החוצה: אישור נועל מספר ותאריך ומסמן את הבקשות "הוזמן". השליחה לחשבשבת (34) ולספק — חלקים 3 ו־4.
 *
 * - טיוטה מבקשות פתוחות של ספק אחד: ספק, מחיר, מטבע ומק"ט מהרכש האחרון שנמצא לבקשה (איתור החומר). בקשה בטיוטה אחת בלבד.
 * - שמירה של הזמנה שאושרה מחזירה אותה לטיוטה (אישור מחדש), והבקשות חוזרות ל"ממתין להזמנה" עד האישור.
 * - אישור: בלי "עצירות" (rules/order.ts checkOrder). המספר נקבע באישור הראשון מהמונה השנתי (שורה נעולה) ונשאר אחר כך.
 * - ביטול: טיוטה נמחקת; הזמנה שאושרה מסומנת "בוטלה". הבקשות משתחררות.
 * הכל ביומן purchase_order_events (לא נערך).
 */
import type { Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError } from "@/lib/mes/api/core";
import { israelYmd } from "@/lib/mes/rules/dates";
import { searchItems, type CodeTypo, type MaterialItemResult, type PurchasedItem } from "@/lib/mes/rules/material-match";
import { checkOrder, currencyOf, parseSupplierDate, parseUrgency, poNumber, supplierDateLate, URGENCY_HE, type OpenElsewhere, type OrderHeaderInput, type OrderLineInput, type OrderStatus } from "@/modules/purchasing/rules/order";
import type { PurchaseLine } from "@/modules/purchasing/rules/status";
import { logEvent, setStatus } from "@/modules/purchasing/server/apply.server";

/** אפשרות לשורה שבאה מבקשה של תחנה: מהאיתור של הבקשה (hash_item.candidates), עם הספק והרכש האחרון */
export type LineOption = { itemKey: string; itemName: string; accountKey: string; accountName: string; price: number; currency: string; number: number; date: string | null };
const asOption = (i: PurchasedItem): LineOption => ({ itemKey: i.itemKey, itemName: i.itemName, accountKey: i.accountKey, accountName: i.accountName, price: i.price, currency: i.currency, number: i.number, date: i.date });
const resultOf = (v: MaterialItemResult | string | null): MaterialItemResult | null => (typeof v === "string" ? (JSON.parse(v) as MaterialItemResult) : v);
/** כל מה שהאיתור הציע לבקשה: הפריט (אם נבחר) ואחריו האפשרויות, בלי כפילות */
const offered = (r: MaterialItemResult | null): PurchasedItem[] => {
  const seen = new Set<string>();
  return [...(r?.item ? [r.item] : []), ...(r?.candidates ?? [])].filter((i) => (seen.has(i.itemKey) ? false : (seen.add(i.itemKey), true)));
};

export type OrderView = {
  id: string;
  number: number | null;
  status: OrderStatus;
  version: number;
  head: OrderHeaderInput;
  docDate: string | null;
  createdBy: string;
  createdAt: string;
  approvedBy: string;
  approvedAt: string;
  lines: (OrderLineInput & { id: string; options: LineOption[]; typo?: CodeTypo })[];
  /** חלק 3: '' / file / verified / mismatch; שידור דרך הסוכן (20.11): queued / sent / failed */
  hashState: HashState;
  hashDiff: string;
  hashCheckedAt: string;
  /** השידור לחשבשבת: למה לא נקלטה, מתי נכנסה לתור ומתי נכתבה לתיקיית הקליטה */
  hashError: string;
  hashQueuedAt: string;
  hashSentAt: string;
  fileAt: string;
  fileBy: string;
  /** הקובץ שירד הוא של הגרסה הנוכחית */
  fileCurrent: boolean;
  /** חלק 4: נמסרה לספק — מתי, איך, למי */
  sentAt: string;
  sentVia: string;
  sentTo: string;
  sentBy: string;
  sentNote: string;
  /** חלק 7: '' ידנית · subcontract — נפתחה לבד לקבלן משנה */
  auto: string;
  /** תאריך שאישר הספק (רישום בלבד, 22.11): YYYY-MM-DD או "", ומי ומתי */
  supplierDate: string;
  supplierDateBy: string;
  supplierDateAt: string;
};

export type HashState = "" | "file" | "queued" | "sent" | "failed" | "verified" | "mismatch";
/** נמצאה בחשבשבת: נעולה כאן */
export const inHash = (s: HashState) => s === "verified" || s === "mismatch";
/** בדרך לחשבשבת (בתור או בתיקיית הקליטה): גם כן נעולה — שינוי עכשיו היה יוצא שונה ממה שנקלט */
export const hashBusy = (s: HashState) => s === "queued" || s === "sent";
const BUSY = "ההזמנה בשידור לחשבשבת — אחרי שהקליטה תסתיים (או תיכשל) אפשר לשנות";
const LOCKED = "ההזמנה כבר בחשבשבת — שינוי או ביטול נעשים בחשבשבת עצמה (פ. נוספות ← שינוי הזמנות / סגירת מסמך)";

const by = (m: Member) => ({ id: m.userId, name: m.displayName });

export async function logOrder(sql: Sql, plantId: string, orderId: string, who: { id: string | null; name: string }, action: string, detail: Record<string, unknown> = {}) {
  await sql`
    insert into purchase_order_events (plant_id, order_id, by_id, by_name, action, detail)
    values (${plantId}, ${orderId}, ${who.id}, ${who.name}, ${action}, ${JSON.stringify(detail)}::jsonb)
  `;
}

type OrderDb = {
  id: string;
  number: number | string | null;
  status: OrderStatus;
  version: number;
  supplier_key: string;
  supplier_name: string;
  doc_date: string | null;
  due_date: string | null;
  note: string;
  internal_note: string;
  urgency: string;
  created_by_name: string;
  created_at: string;
  approved_by_name: string;
  approved_at: string | null;
  hash_state: HashState;
  hash_diff: string;
  hash_checked_at: string | null;
  hash_error: string;
  hash_queued_at: string | null;
  hash_sent_at: string | null;
  file_at: string | null;
  file_by_name: string;
  file_version: number | null;
  sent_at: string | null;
  sent_via: string;
  sent_to: string;
  sent_by_name: string;
  sent_note: string;
  auto?: string;
  supplier_date: string | null;
  supplier_date_by: string;
  supplier_date_at: string | null;
};
type LineDb = {
  id: string;
  item_key: string;
  item_name: string;
  details: string;
  qty: number | string;
  unit: string;
  price: number | string;
  currency: string;
  due_date: string | null;
  request_id: string | null;
  job_no: string;
  last_price: number | string | null;
  last_currency: string | null;
  last_number: number | string | null;
  last_date: string | null;
};

const n = (v: number | string | null) => (v === null || v === undefined ? null : Number(v));

export async function loadOrder(sql: Sql, plantId: string, id: string): Promise<OrderView> {
  const o = (
    await sql<OrderDb>`
      select id, number, status, version, supplier_key, supplier_name, doc_date::text as doc_date, due_date::text as due_date, note, internal_note, urgency,
             created_by_name, created_at::text as created_at, approved_by_name, approved_at::text as approved_at,
             hash_state, hash_diff, hash_checked_at::text as hash_checked_at, hash_error, hash_queued_at::text as hash_queued_at, hash_sent_at::text as hash_sent_at,
             file_at::text as file_at, file_by_name, file_version,
             sent_at::text as sent_at, sent_via, sent_to, sent_by_name, sent_note, auto,
             supplier_date::text as supplier_date, supplier_date_by, supplier_date_at::text as supplier_date_at
      from purchase_orders where id = ${id} and plant_id = ${plantId}
    `
  )[0];
  if (!o) throw new MesError("ההזמנה לא נמצאה");
  const lines = await sql<LineDb>`
    select id, item_key, item_name, details, qty, unit, price, currency, due_date::text as due_date, request_id, job_no,
           last_price, last_currency, last_number, last_date::text as last_date
    from purchase_lines where order_id = ${id} and plant_id = ${plantId} order by line_no
  `;
  const reqIds = [...new Set(lines.map((l) => l.request_id).filter((x): x is string => Boolean(x)))];
  const results = new Map(
    reqIds.length
      ? (await sql<{ id: string; hash_item: MaterialItemResult | string | null }>`select id, hash_item from material_requests where plant_id = ${plantId} and id = any(${reqIds})`).map((r) => [r.id, resultOf(r.hash_item)] as const)
      : [],
  );
  return {
    id: o.id,
    number: n(o.number),
    status: o.status,
    version: o.version,
    head: { supplierKey: o.supplier_key, supplierName: o.supplier_name, due: o.due_date, note: o.note, internalNote: o.internal_note, urgency: parseUrgency(o.urgency) },
    docDate: o.doc_date,
    createdBy: o.created_by_name,
    createdAt: o.created_at,
    approvedBy: o.approved_by_name,
    approvedAt: o.approved_at ?? "",
    hashState: o.hash_state,
    hashDiff: o.hash_diff,
    hashCheckedAt: o.hash_checked_at ?? "",
    hashError: o.hash_error ?? "",
    hashQueuedAt: o.hash_queued_at ?? "",
    hashSentAt: o.hash_sent_at ?? "",
    fileAt: o.file_at ?? "",
    fileBy: o.file_by_name,
    fileCurrent: Boolean(o.file_at) && o.file_version === o.version,
    supplierDate: o.supplier_date ?? "",
    supplierDateBy: o.supplier_date_by ?? "",
    supplierDateAt: o.supplier_date_at ?? "",
    sentAt: o.sent_at ?? "",
    sentVia: o.sent_via,
    sentTo: o.sent_to,
    sentBy: o.sent_by_name,
    sentNote: o.sent_note,
    auto: o.auto ?? "",
    lines: lines.map((l) => ({
      id: l.id,
      itemKey: l.item_key,
      itemName: l.item_name,
      details: l.details,
      qty: Number(l.qty),
      unit: l.unit,
      price: Number(l.price),
      currency: l.currency,
      due: l.due_date,
      jobNo: l.job_no,
      requestId: l.request_id,
      lastPrice: n(l.last_price),
      lastCurrency: l.last_currency,
      lastNumber: n(l.last_number),
      lastDate: l.last_date,
      // אפשרויות רק לשורה שעוד בלי מק"ט, או שהמק"ט שלה לא נבחר בבטחה: ללחיצה אחת
      // אזהרת טעות הקלדה בחשבשבת: המק"ט בשורה נשאר המפתח של חשבשבת, והאזהרה רק מוצגת
      ...(l.request_id && results.get(l.request_id)?.typo ? { typo: results.get(l.request_id)!.typo } : {}),
      options: l.request_id ? offered(results.get(l.request_id) ?? null).filter((i) => i.itemKey !== l.item_key).map(asOption) : [],
    })),
  };
}

/** פריטים שכבר בהזמנה פתוחה אחרת: טיוטה / הזמנה שלנו, או שורה פתוחה בחשבשבת (הקריאה האחרונה) */
export async function openElsewhere(sql: Sql, plantId: string, orderId: string): Promise<OpenElsewhere[]> {
  const ours = await sql<{ item_key: string; number: number | string | null; status: string }>`
    select l.item_key, o.number, o.status from purchase_lines l join purchase_orders o on o.id = l.order_id
    where l.plant_id = ${plantId} and o.status in ('draft', 'approved') and o.id <> ${orderId} and l.item_key <> ''
  `;
  const snap = (await sql<{ lines: PurchaseLine[] | string }>`select lines from purchase_snapshot where plant_id = ${plantId}`)[0];
  const lines: PurchaseLine[] = snap ? (typeof snap.lines === "string" ? (JSON.parse(snap.lines) as PurchaseLine[]) : snap.lines) : [];
  const { poNumberText } = await import("@/modules/purchasing/rules/order");
  return [
    ...ours.map((r) => ({ itemKey: r.item_key, where: r.status === "draft" ? "טיוטה אחרת" : `הזמנה ${poNumberText(n(r.number))}` })),
    ...lines.filter((l) => l.open > 0).map((l) => ({ itemKey: l.itemKey, where: `הזמנה ${l.number} בחשבשבת` })),
  ];
}

export async function checkFor(sql: Sql, plantId: string, o: OrderView) {
  return checkOrder(o.head, o.lines, await openElsewhere(sql, plantId, o.id));
}

type ReqForDraft = { id: string; status: string; gf_order_id: string | null; qty: number | string; name: string; hash_item: MaterialItemResult | string | null };

/** טיוטה מבקשות פתוחות. כולן של אותו ספק (מהרכש האחרון), או בלי ספק ידוע */
export async function draftFromRequests(sql: Sql, member: Member, requestIds: string[]): Promise<string> {
  const ids = [...new Set(requestIds)].slice(0, 40);
  if (!ids.length) throw new MesError("לא נבחרו בקשות");
  const rows = await sql<ReqForDraft>`
    select r.id, r.status, r.gf_order_id, r.qty, m.name, r.hash_item
    from material_requests r join station_materials m on m.id = r.material_id
    where r.plant_id = ${member.plantId} and r.id = any(${ids})
  `;
  if (rows.length !== ids.length) throw new MesError("בקשה לא נמצאה");
  // השורות בסדר שבו הבקשות נבחרו
  rows.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  for (const r of rows) {
    if (r.status !== "open") throw new MesError(`${r.name}: הבקשה לא ממתינה להזמנה`);
    if (r.gf_order_id) throw new MesError(`${r.name}: הבקשה כבר בטיוטה או בהזמנה`);
  }
  const items = rows.map((r) => {
    const res = typeof r.hash_item === "string" ? (JSON.parse(r.hash_item) as MaterialItemResult) : r.hash_item;
    return { r, item: res?.item ?? null };
  });
  const suppliers = [...new Set(items.map((x) => x.item?.accountKey?.trim()).filter(Boolean))];
  if (suppliers.length > 1) throw new MesError("הבקשות מספקים שונים — טיוטה לכל ספק בנפרד");
  const supplier = items.find((x) => x.item?.accountKey)?.item;
  const id = crypto.randomUUID();
  await sql`
    insert into purchase_orders (id, plant_id, supplier_key, supplier_name, created_by, created_by_name)
    values (${id}, ${member.plantId}, ${supplier?.accountKey?.trim() ?? ""}, ${supplier?.accountName?.trim() ?? ""}, ${member.userId}, ${member.displayName})
  `;
  let no = 0;
  for (const { r, item } of items) {
    no++;
    const currency = currencyOf(item?.currency);
    await sql`
      insert into purchase_lines (id, order_id, plant_id, line_no, item_key, item_name, details, qty, unit, price, currency, request_id, last_price, last_currency, last_number, last_date)
      values (${crypto.randomUUID()}, ${id}, ${member.plantId}, ${no}, ${item?.itemKey ?? ""}, ${item?.itemName || r.name}, ${item?.details ?? ""}, ${Number(r.qty)}, '',
              ${item?.price ?? 0}, ${currency}, ${r.id}, ${item?.price ?? null}, ${item ? currency : null}, ${item?.number ?? null}, ${item?.date ?? null}::date)
    `;
    await sql`update material_requests set gf_order_id = ${id} where id = ${r.id} and plant_id = ${member.plantId}`;
    await logEvent(sql, member.plantId, r.id, by(member), "draft", { order: id });
  }
  await logOrder(sql, member.plantId, id, by(member), "create", { requests: ids.length, supplier: supplier?.accountKey ?? "" });
  return id;
}

/** חיפוש בפריטים שהוזמנו בחצי השנה (האינדקס שההתאמה משתמשת בו), לפי קוד או שם */
export async function searchPurchased(sql: Sql, plantId: string, query: string): Promise<LineOption[]> {
  const rows = await sql<{ last_order: PurchasedItem | string }>`select last_order from material_items where plant_id = ${plantId}`;
  return searchItems(rows.map((r) => (typeof r.last_order === "string" ? (JSON.parse(r.last_order) as PurchasedItem) : r.last_order)).filter(Boolean), query).map(asOption);
}

/** פריט לפי מק"ט מתוך מה שהוצע לבקשה או מהאינדקס של המפעל (לא מה שהדפדפן שלח) */
async function itemFor(sql: Sql, plantId: string, requestId: string | null, itemKey: string): Promise<PurchasedItem | null> {
  if (requestId) {
    const r = (await sql<{ hash_item: MaterialItemResult | string | null }>`select hash_item from material_requests where id = ${requestId} and plant_id = ${plantId}`)[0];
    const hit = offered(resultOf(r?.hash_item ?? null)).find((i) => i.itemKey === itemKey);
    if (hit) return hit;
  }
  const row = (await sql<{ last_order: PurchasedItem | string }>`select last_order from material_items where plant_id = ${plantId} and item_key = ${itemKey}`)[0];
  return row ? (typeof row.last_order === "string" ? (JSON.parse(row.last_order) as PurchasedItem) : row.last_order) : null;
}

/**
 * בחירה בשורה בטיוטה: מק"ט, שם, פרטים, הספק (כשבטיוטה אין), המחיר כשאין מחיר, והרכש האחרון. save: נשמר בזיכרון ("להבא שמור") כשהשורה מבקשה של תחנה.
 * לא נשלח כלום לספק ולא לחשבשבת.
 */
export async function chooseLineItem(sql: Sql, member: Member, orderId: string, lineId: string, itemKey: string, save: boolean): Promise<void> {
  const o = await loadOrder(sql, member.plantId, orderId);
  if (o.status !== "draft") throw new MesError("אפשר לבחור פריט רק בטיוטה");
  if (inHash(o.hashState)) throw new MesError(LOCKED);
  if (hashBusy(o.hashState)) throw new MesError(BUSY);
  const line = o.lines.find((l) => l.id === lineId);
  if (!line) throw new MesError("השורה לא נמצאה");
  const item = await itemFor(sql, member.plantId, line.requestId, itemKey.trim());
  if (!item) throw new MesError(`המק"ט ${itemKey} לא נמצא בפריטים שהוזמנו`);
  const currency = currencyOf(item.currency);
  await sql`
    update purchase_lines set item_key = ${item.itemKey}, item_name = ${item.itemName}, details = ${line.details.trim() || item.details},
      price = ${line.price > 0 ? line.price : item.price}, currency = ${line.price > 0 ? line.currency : currency},
      last_price = ${item.price}, last_currency = ${currency}, last_number = ${item.number}, last_date = ${item.date}::date
    where id = ${lineId} and order_id = ${orderId} and plant_id = ${member.plantId}
  `;
  if (!o.head.supplierKey.trim() && item.accountKey?.trim()) {
    await sql`update purchase_orders set supplier_key = ${item.accountKey.trim()}, supplier_name = ${item.accountName?.trim() ?? ""}, updated_at = now() where id = ${orderId} and plant_id = ${member.plantId} and supplier_key = ''`;
  }
  if (save && line.requestId) await (await import("@/lib/mes/material-item.server")).learnItemChoice({ plantId: member.plantId, requestId: line.requestId, item, by: member.displayName });
  await logOrder(sql, member.plantId, orderId, by(member), "choose-item", { line: lineId, item: item.itemKey, saved: save && Boolean(line.requestId) });
}

export async function newDraft(sql: Sql, member: Member): Promise<string> {
  const id = crypto.randomUUID();
  await sql`insert into purchase_orders (id, plant_id, created_by, created_by_name) values (${id}, ${member.plantId}, ${member.userId}, ${member.displayName})`;
  await logOrder(sql, member.plantId, id, by(member), "create", {});
  return id;
}

/** הבקשות שבהזמנה חוזרות ל"ממתין להזמנה" (ביטול / שינוי אחרי אישור) */
async function requestsBackToOpen(sql: Sql, member: Member, orderId: string, release: boolean, why: string) {
  const reqs = await sql<{ id: string; status: string }>`select id, status from material_requests where plant_id = ${member.plantId} and gf_order_id = ${orderId}`;
  for (const r of reqs) {
    if (r.status === "ordered" && !(await linkedToHash(sql, member.plantId, r.id))) {
      await sql`update material_requests set po_number = null, po_date = null, po_due = null, po_qty = null, po_received = null where id = ${r.id} and plant_id = ${member.plantId}`;
      await setStatus(sql, member.plantId, r.id, "open", by(member), why, { from: r.status, order: orderId });
    }
    if (release) {
      await sql`update material_requests set gf_order_id = null where id = ${r.id} and plant_id = ${member.plantId}`;
      await logEvent(sql, member.plantId, r.id, by(member), "release", { order: orderId });
    }
  }
}

const linkedToHash = async (sql: Sql, plantId: string, requestId: string) =>
  Boolean((await sql<{ x: number }>`select 1 as x from material_requests where id = ${requestId} and plant_id = ${plantId} and po_line_id is not null`)[0]);

/** שמירה: כותרת + כל השורות. אחרי אישור — חזרה לטיוטה (אישור מחדש). בקשה שהוסרה מהשורות משתחררת */
export async function saveOrder(sql: Sql, member: Member, id: string, head: OrderHeaderInput, lines: (OrderLineInput & { id?: string })[]): Promise<{ reapprove: boolean }> {
  const o = await loadOrder(sql, member.plantId, id);
  if (o.status === "cancelled") throw new MesError("ההזמנה בוטלה");
  if (inHash(o.hashState)) throw new MesError(LOCKED);
  if (hashBusy(o.hashState)) throw new MesError(BUSY);
  if (lines.length > 60) throw new MesError("עד 60 שורות בהזמנה");
  const mine = new Set(o.lines.map((l) => l.requestId).filter(Boolean));
  for (const l of lines) if (l.requestId && !mine.has(l.requestId)) throw new MesError("שורה עם בקשה שלא שייכת להזמנה");
  const reapprove = o.status === "approved";
  if (reapprove) {
    // קובץ שכבר ירד הוא של הגרסה הקודמת: לא לקלוט אותו (המסך אומר את זה)
    await sql`update purchase_orders set status = 'draft', version = version + 1, approved_by = null, approved_by_name = '', approved_at = null, hash_state = '', hash_error = '' where id = ${id} and plant_id = ${member.plantId}`;
    await requestsBackToOpen(sql, member, id, false, "ההזמנה שונתה אחרי אישור — ממתינה לאישור מחדש");
  }
  await sql`
    update purchase_orders set supplier_key = ${head.supplierKey.trim()}, supplier_name = ${head.supplierName.trim()}, due_date = ${head.due}::date,
      note = ${head.note}, internal_note = ${head.internalNote}, urgency = ${head.urgency}, updated_at = now()
    where id = ${id} and plant_id = ${member.plantId}
  `;
  // הבחירה ביומן ההזמנה: רק כשהרמה השתנתה
  if (head.urgency !== o.head.urgency) await logOrder(sql, member.plantId, id, by(member), "urgency", { from: o.head.urgency, to: head.urgency, label: URGENCY_HE[head.urgency] });
  // שורה שכבר הייתה שומרת את המזהה ואת נתוני הנייר שלה (קליטת נייר והפקעות מקושרות לשורה, rules/paper.ts)
  const oldPaper = new Map(
    (await sql<{ id: string; paper: unknown }>`select id, paper from purchase_lines where order_id = ${id} and plant_id = ${member.plantId}`).map((r) => [
      r.id,
      r.paper === null || r.paper === undefined ? null : typeof r.paper === "string" ? r.paper : JSON.stringify(r.paper),
    ]),
  );
  await sql`delete from purchase_lines where order_id = ${id} and plant_id = ${member.plantId}`;
  const before = new Map(o.lines.map((l) => [l.id, l.itemKey]));
  let no = 0;
  for (const l of lines) {
    no++;
    const same = l.id && oldPaper.has(l.id) ? l.id : null;
    await sql`
      insert into purchase_lines (id, order_id, plant_id, line_no, item_key, item_name, details, qty, unit, price, currency, due_date, request_id, job_no, last_price, last_currency, last_number, last_date, paper)
      values (${same ?? crypto.randomUUID()}, ${id}, ${member.plantId}, ${no}, ${l.itemKey.trim()}, ${l.itemName.trim()}, ${l.details.trim()}, ${l.qty}, ${l.unit.trim()}, ${l.price}, ${l.currency},
              ${l.due}::date, ${l.requestId}, ${l.jobNo.trim()}, ${l.lastPrice}, ${l.lastCurrency}, ${l.lastNumber}, ${l.lastDate}::date, ${same ? (oldPaper.get(same) ?? null) : null}::jsonb)
    `;
  }
  const kept = new Set(lines.map((l) => l.requestId).filter(Boolean));
  for (const r of mine) {
    if (kept.has(r)) continue;
    await sql`update material_requests set gf_order_id = null where id = ${r} and plant_id = ${member.plantId} and gf_order_id = ${id}`;
    await logEvent(sql, member.plantId, r!, by(member), "release", { order: id });
  }
  // מנהל שינה את המק"ט בשורה של בקשה: גם זה נלמד (המפעל הזה, לפי התווית והשם)
  for (const l of lines) {
    const key = l.itemKey.trim();
    if (!l.requestId || !key || !l.id || !before.has(l.id) || before.get(l.id) === key) continue;
    const item = await itemFor(sql, member.plantId, l.requestId, key);
    if (item) await (await import("@/lib/mes/material-item.server")).learnItemChoice({ plantId: member.plantId, requestId: l.requestId, item, by: member.displayName });
  }
  await logOrder(sql, member.plantId, id, by(member), reapprove ? "edit-after-approval" : "save", { lines: lines.length });
  // PURCHASING-V2: שורה שהוסרה משחררת את הדרישות שלה; אחרי אישור — הדרישות חוזרות ל"בטיוטה"
  await (await import("@/modules/purchasing/server/requisitions.server")).afterOrderChange(sql, member.plantId, id, false);
  return { reapprove };
}

/** אישור: בעלים או אדמיניסטרציה. בלי עצירות. מספר מהמונה (פעם אחת), תאריך היום, הבקשות → "הוזמן" */
export async function approveOrder(sql: Sql, member: Member, id: string): Promise<{ number: number; warn: string[]; queued: boolean }> {
  const o = await loadOrder(sql, member.plantId, id);
  if (o.status !== "draft") throw new MesError(o.status === "approved" ? "ההזמנה כבר אושרה" : "ההזמנה בוטלה");
  const check = await checkFor(sql, member.plantId, o);
  if (check.stop.length) throw new MesError(`אי אפשר לאשר: ${check.stop.join(" · ")}`);
  const today = israelYmd();
  let number = o.number;
  if (!number) {
    const year = Number(today.slice(0, 4));
    const seq = (
      await sql<{ last: number | string }>`
        insert into purchase_counters (plant_id, year, last) values (${member.plantId}, ${year}, 1)
        on conflict (plant_id, year) do update set last = purchase_counters.last + 1
        returning last
      `
    )[0]!;
    number = poNumber(year, Number(seq.last));
  }
  const done = await sql<{ id: string }>`
    update purchase_orders set status = 'approved', number = ${number}, doc_date = ${today}::date, approved_by = ${member.userId}, approved_by_name = ${member.displayName},
      approved_at = now(), updated_at = now()
    where id = ${id} and plant_id = ${member.plantId} and status = 'draft' and version = ${o.version}
    returning id
  `;
  if (!done[0]) throw new MesError("ההזמנה השתנתה בינתיים — טענו מחדש ואשרו שוב");
  for (const l of o.lines) {
    if (!l.requestId) continue;
    const r = (await sql<{ status: string; po_line_id: string | null }>`select status, po_line_id from material_requests where id = ${l.requestId} and plant_id = ${member.plantId}`)[0];
    if (!r || r.po_line_id) continue;
    await sql`
      update material_requests set po_number = ${number}, po_date = ${today}::date, po_due = ${l.due ?? o.head.due}::date, po_qty = ${l.qty}, po_received = 0
      where id = ${l.requestId} and plant_id = ${member.plantId}
    `;
    if (r.status !== "ordered") await setStatus(sql, member.plantId, l.requestId, "ordered", by(member), "", { from: r.status, order: id, number });
  }
  await logOrder(sql, member.plantId, id, by(member), "approve", { number, version: o.version, warn: check.warn });
  // PURCHASING-V2: הדרישות של ההזמנה → "הוזמן", המשימות שלהן ושל הטיוטה נסגרות
  await (await import("@/modules/purchasing/server/requisitions.server")).afterApprove(sql, member.plantId, id);
  await (await import("@/modules/purchasing/server/suppliers.server")).learnFromApproved(sql, member.plantId, id);
  const { hashAutoOn, queueOrder } = await import("@/modules/purchasing/server/hash-send.server");
  const queued = (await hashAutoOn(sql, member.plantId)) && (await queueOrder(sql, member.plantId, id, by(member), "approve"));
  return { number, warn: check.warn, queued };
}

/** ביטול: טיוטה נמחקת, הזמנה שאושרה מסומנת "בוטלה". הבקשות משתחררות */
export async function cancelOrder(sql: Sql, member: Member, id: string, reason: string): Promise<{ deleted: boolean }> {
  const o = await loadOrder(sql, member.plantId, id);
  if (o.status === "cancelled") return { deleted: false };
  if (inHash(o.hashState)) throw new MesError(LOCKED);
  if (hashBusy(o.hashState)) throw new MesError(BUSY);
  await requestsBackToOpen(sql, member, id, true, reason || "ההזמנה בוטלה");
  // PURCHASING-V2: הדרישות חוזרות ל"אושרה" בלי טיוטה (המשרד רואה אותן ב"דרישות")
  await (await import("@/modules/purchasing/server/requisitions.server")).afterOrderChange(sql, member.plantId, id, true);
  if (o.status === "draft" && !o.number) {
    await logOrder(sql, member.plantId, id, by(member), "delete-draft", { reason });
    await sql`delete from purchase_orders where id = ${id} and plant_id = ${member.plantId}`;
    return { deleted: true };
  }
  await sql`update purchase_orders set status = 'cancelled', updated_at = now() where id = ${id} and plant_id = ${member.plantId}`;
  await logOrder(sql, member.plantId, id, by(member), "cancel", { reason, number: o.number });
  return { deleted: false };
}

/**
 * תאריך שאישר הספק. נקבע, משתנה ומתבטל גם בהזמנה מאושרת ואפילו שכבר בחשבשבת, בלי אישור מחדש ובלי גרסה חדשה (לא משנה את ההזמנה
 * ולא את הקובץ לחשבשבת). איחור הספק נמדד מולו כשהוא קיים (rules/status.ts lateDue). הזמנה שבוטלה או טיוטה — לא. כל שינוי נרשם ביומן עם הערך הקודם והחדש.
 */
export async function setSupplierDate(sql: Sql, member: Member, id: string, value: unknown): Promise<void> {
  const o = await loadOrder(sql, member.plantId, id);
  if (o.status !== "approved") throw new MesError("תאריך שאישר הספק נרשם רק בהזמנה מאושרת");
  let next: string;
  try {
    next = parseSupplierDate(value, o.docDate);
  } catch (e) {
    throw new MesError(e instanceof Error ? e.message : "תאריך לא תקין");
  }
  if (next === o.supplierDate) return;
  await sql`
    update purchase_orders set supplier_date = ${next || null}, supplier_date_by = ${next ? member.displayName : ""}, supplier_date_at = ${next ? new Date().toISOString() : null}::timestamptz
    where id = ${id} and plant_id = ${member.plantId}
  `;
  // מאוחר מהתאריך המבוקש: נרשם ביומן, ומכאן האיחור של הספק נמדד מול התאריך שאישר (rules/status.ts lateDue)
  await logOrder(sql, member.plantId, id, by(member), "supplier-date", { from: o.supplierDate, to: next, requested: o.head.due, late: supplierDateLate(next, o.head.due) });
}

export type OrderListRow = { id: string; number: number | null; status: OrderStatus; supplier: string; lines: number; createdAt: string; approvedAt: string; version: number; urgency: "regular" | "urgent"; dueDate: string; supplierDate: string };

export async function listOrders(sql: Sql, plantId: string): Promise<OrderListRow[]> {
  const rows = await sql<{ id: string; number: number | string | null; status: OrderStatus; supplier: string; lines: number | string; created_at: string; approved_at: string | null; version: number; urgency: string; due_date: string | null; supplier_date: string | null }>`
    select o.id, o.number, o.status, coalesce(nullif(o.supplier_name, ''), o.supplier_key) as supplier, (select count(*) from purchase_lines l where l.order_id = o.id) as lines,
           o.created_at::text as created_at, o.approved_at::text as approved_at, o.version, o.urgency,
           o.due_date::text as due_date, o.supplier_date::text as supplier_date
    from purchase_orders o
    where o.plant_id = ${plantId} and (o.status in ('draft', 'approved') or o.updated_at >= now() - interval '14 days')
    order by o.status = 'draft' desc, o.created_at desc limit 100
  `;
  return rows.map((r) => ({ id: r.id, number: n(r.number), status: r.status, supplier: r.supplier, lines: Number(r.lines), createdAt: r.created_at, approvedAt: r.approved_at ?? "", version: r.version, urgency: parseUrgency(r.urgency), dueDate: r.due_date ?? "", supplierDate: r.supplier_date ?? "" }));
}

export async function orderEvents(sql: Sql, plantId: string, id: string) {
  return sql<{ at: string; by_name: string; action: string; detail: Record<string, unknown> | string }>`
    select at::text as at, by_name, action, detail from purchase_order_events where plant_id = ${plantId} and order_id = ${id} order by at, id
  `;
}

/**
 * חלק 3: הקובץ לחשבשבת (IMOVEIN קוד 34) להזמנה שאושרה. נרשם מי הוריד ומתי, ולאיזו גרסה. קליטה — בחלון היבוא אצל איש ה־IT לשעבר:
 * מאגר זמני לניסיון, קבוע למסמך אמיתי (רק במילה של הבעלים). אחרי קליטה לקבוע — הקריאה החוזרת מוצאת אותה (applyPurchasing).
 */
export async function orderFile(sql: Sql, member: Member, id: string, rates: Record<string, number>): Promise<{ doc: string; prm: string; number: number }> {
  const o = await loadOrder(sql, member.plantId, id);
  if (o.status !== "approved" || !o.number || !o.docDate) throw new MesError("קובץ לחשבשבת — רק להזמנה מאושרת");
  if (inHash(o.hashState)) throw new MesError("ההזמנה כבר נמצאה בחשבשבת — אין צורך בקובץ נוסף (קליטה שנייה תיפסל ככפילות)");
  if (hashBusy(o.hashState)) throw new MesError("ההזמנה בשידור אוטומטי לחשבשבת — קובץ ביד היה נקלט פעמיים");
  const { buildPoFile, checkPoFile } = await import("@/modules/purchasing/rules/po-file");
  // אותה הזמנה כמו בשידור דרך הסוכן
  const { poFileInput } = await import("@/modules/purchasing/server/hash-send.server");
  const input = poFileInput(o, rates);
  const stop = checkPoFile(input);
  if (stop.length) throw new MesError(`אין קובץ: ${stop.join(" · ")}`);
  const file = buildPoFile(input);
  await sql`
    update purchase_orders set file_at = now(), file_by_name = ${member.displayName}, file_version = version,
      hash_state = case when hash_state = '' then 'file' else hash_state end
    where id = ${id} and plant_id = ${member.plantId}
  `;
  await logOrder(sql, member.plantId, id, by(member), "file", { number: o.number, version: o.version, lines: o.lines.length });
  return { doc: file.doc, prm: file.prm, number: o.number };
}
