/**
 * "רכש היום" — רכש, חלק 1 (בעלים 16.11.2026): בקשות חומר עזר מהתחנות מול הזמנות הרכש בחשבשבת. בעלים ואדמיניסטרציה.
 * בלי שום השפעה החוצה: GOLD FLOW לא כותב לחשבשבת ולא שולח לספק. רק קורא, מציע שיוך, ואדם מאשר.
 *
 * - בקשה פתוחה + הזמנה עם אותו מק"ט → הצעה "נראה שהוזמן ב־N" (שייך / לא קשור).
 * - הזמנה בחשבשבת בלי בקשה (הוזמנה בטלפון) → "נמצא בחשבשבת בלי בקשה" (שייך לבקשה / לא קשור).
 * - אחרי שיוך: הסטטוס מתעדכן מכל קריאה של הסוכן (הוזמן / הגיע חלקית / הגיע / הגיע פחות), ובאיחור כשהצפי עבר.
 * - "לא צריך", "פתיחה מחדש" ו"הגיע" ידני: גם למנהל הייצור (בעלים: "כפתור הגיע ידני למשרד ולמנהל הייצור").
 * - הסוכן לא מחובר: המסך אומר את זה, ומראה את הקריאה האחרונה עם השעה שלה — אף פעם לא "לא הוזמן" בגלל זה.
 * ספק ומחיר מגיעים רק לכאן (בעלים ואדמיניסטרציה). מסך התחנה מקבל סטטוס, מספר וצפי בלבד (api/materials.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { israelYmd } from "@/lib/mes/rules/dates";
import { shapeHashAnswer, type HashAnswers } from "@/lib/mes/rules/hash-query";
import type { MaterialItemResult } from "@/lib/mes/rules/material-match";
import {
  FINAL_STATUSES,
  STATUS_HE,
  WAITING_STATUSES,
  isLate,
  lateDue,
  isRequestStatus,
  lineState,
  suggestLine,
  unlinkedLines,
  type LineState,
  type PurchaseLine,
  type RequestStatus,
} from "@/modules/purchasing/rules/status";
import { hasRole } from "@/lib/mes/rules/roles";
import { hasGrant } from "@/modules/registry";
import type { OpenPo } from "@/modules/purchasing/rules/receipt";
import type { ReceiptView, recentReceipts } from "@/modules/purchasing/server/receive.server";
import type { ReceiptNote } from "@/modules/purchasing/rules/receipt";
import type { InvoiceCandidate, InvoiceListRow, InvoiceView } from "@/modules/purchasing/server/invoices.server";
import type { ClosureRow } from "@/modules/purchasing/server/closures.server";
import type { learnedItems, listSubPrices } from "@/modules/purchasing/server/subcontract.server";
import type { PurchasedItem } from "@/lib/mes/rules/material-match";

type SubSetup = Awaited<ReturnType<typeof listSubPrices>> & { items: Awaited<ReturnType<typeof learnedItems>> };
import { ORDER_STATUS_HE, parseUrgency, poNumberText, totalsByCurrency, URGENCY_HE, type OrderCheck, type OrderHeaderInput, type OrderLineInput, type OrderStatus, type Urgency } from "@/modules/purchasing/rules/order";
import type { OrderListRow, OrderView } from "@/modules/purchasing/server/orders.server";
import { setRateSource, type RateSource } from "@/modules/purchasing/rules/rate-source";
import { lastSendFailed, sendLog, type SendAttempt } from "@/modules/purchasing/rules/send";
import { MesError, num, obj, requireMember, requireModule, settle, str, type Member, type Result } from "@/lib/mes/api/core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const ordersServer = () => import("@/modules/purchasing/server/orders.server");
const blobServer = () => import("@/lib/mes/files/blob.server");
const hashSendServer = () => import("@/modules/purchasing/server/hash-send.server");

/** כמה ימים מוצגים בקשות שנסגרו (הגיע / לא צריך) */
const DONE_DAYS = 14;

export type PurchaseLineView = {
  lineId: number;
  number: number;
  date: string | null;
  due: string | null;
  itemKey: string;
  itemName: string;
  details: string;
  qty: number;
  open: number;
  received: number;
  state: LineState;
  supplier: string;
  price: number;
  currency: string;
};

export type PurchaseRequestRow = {
  id: string;
  centerId: string;
  center: string;
  material: string;
  photo: string;
  qty: number;
  by: string;
  createdAt: string;
  status: RequestStatus;
  statusText: string;
  statusBy: string;
  statusAt: string;
  note: string;
  /** המק"ט שנמצא לבקשה (איתור החומר, api/materials.ts) */
  item: { key: string; name: string; unsure: boolean } | null;
  /** ההזמנה ששויכה */
  po: (PurchaseLineView & { found: boolean }) | null;
  late: boolean;
  /** תאריך שאישר הספק בהזמנה שלנו (האיחור נמדד מולו; po.due נשאר המבוקש) */
  supplierDate: string;
  /** הצעה לבקשה פתוחה */
  suggestion: PurchaseLineView | null;
  /** הטיוטה / ההזמנה של GOLD FLOW שהבקשה בתוכה (חלק 2) */
  gfOrder: { id: string; number: string; status: OrderStatus } | null;
};

export type PurchaseToday = {
  hash: { state: "ok" | "offline" | "error" | "none"; error: string; at: string | null };
  open: PurchaseRequestRow[];
  waiting: PurchaseRequestRow[];
  done: PurchaseRequestRow[];
  unlinked: (PurchaseLineView & { hint: string | null })[];
  /** לבחירה ב"שייך לבקשה" */
  openChoices: { id: string; label: string }[];
  /** מנהל הייצור: סימונים ידניים בלבד, בלי שיוך ובלי ספק ומחיר */
  canLink: boolean;
  /** הזמנות ב־GOLD FLOW (טיוטות ומאושרות) — בעלים ואדמיניסטרציה */
  orders: (OrderListRow & { numberText: string; statusText: string })[];
  /** קבלות סחורה מהמחסן ב־14 הימים האחרונים (חלק 5) — בלי מחירים, גם למנהל הייצור */
  receipts: Awaited<ReturnType<typeof recentReceipts>>;
  /** חלק 6: חשבוניות ספק (בעלים ואדמיניסטרציה) ובקשות לסגור יתרה */
  invoices: InvoiceListRow[];
  closures: ClosureRow[];
};

/** המודול כבוי במפעל: כאילו אין רכש (src/modules/registry.ts). הבדיקה עצמה אחת לכל המודולים: requireModule בליבה */
const requirePurchasing = (member: Member) => requireModule(member, "purchasing");

function canManual(member: Member) {
  return hasRole(member, "admin", "production");
}

function requireLink(member: Member) {
  if (!hasRole(member, "admin")) throw new MesError("רכש — לבעלים ולאדמיניסטרציה");
}

function lineView(l: PurchaseLine, prices: boolean): PurchaseLineView {
  return {
    lineId: l.lineId,
    number: l.number,
    date: l.date,
    due: l.due,
    itemKey: l.itemKey,
    itemName: l.itemName,
    details: l.details,
    qty: l.qty,
    open: l.open,
    received: l.received,
    state: lineState(l),
    supplier: prices ? l.accountName || l.accountKey : "",
    price: prices ? l.price : 0,
    currency: prices ? l.currency : "",
  };
}

async function snapshot(sql: Sql, plantId: string): Promise<{ lines: PurchaseLine[]; at: string | null }> {
  const row = (await sql<{ at: string; lines: PurchaseLine[] | string }>`select at::text as at, lines from purchase_snapshot where plant_id = ${plantId}`)[0];
  if (!row) return { lines: [], at: null };
  return { lines: typeof row.lines === "string" ? (JSON.parse(row.lines) as PurchaseLine[]) : row.lines, at: row.at };
}

type ReqRow = {
  id: string;
  center_id: string;
  name: string;
  photo: string;
  qty: number | string;
  by: string;
  created_at: string;
  status: string;
  status_by_name: string;
  status_at: string | null;
  status_note: string;
  hash_item: MaterialItemResult | string | null;
  po_line_id: number | string | null;
  po_number: number | string | null;
  po_date: string | null;
  po_due: string | null;
  po_qty: number | string | null;
  po_received: number | string | null;
  gf_order_id: string | null;
  gf_number: number | string | null;
  gf_status: OrderStatus | null;
  gf_supplier_date: string | null;
};

const itemOf = (v: MaterialItemResult | string | null) => {
  const r = typeof v === "string" ? (JSON.parse(v) as MaterialItemResult) : v;
  const i = r?.item;
  return i?.itemKey ? { key: i.itemKey, name: i.itemName, unsure: r?.status !== "found" } : null;
};

async function buildView(sql: Sql, member: Member, lines: PurchaseLine[], hash: PurchaseToday["hash"]): Promise<PurchaseToday> {
  const plantId = member.plantId;
  const prices = hasRole(member, "admin");
  const today = israelYmd();
  const rows = await sql<ReqRow>`
    select r.id, r.center_id, m.name, m.photo, r.qty, r.requested_by_name as by, r.created_at::text as created_at, r.status, r.status_by_name,
           r.status_at::text as status_at, r.status_note, r.hash_item, r.po_line_id, r.po_number, r.po_date::text as po_date, r.po_due::text as po_due, r.po_qty, r.po_received,
           r.gf_order_id, o.number as gf_number, o.status as gf_status, o.supplier_date::text as gf_supplier_date
    from material_requests r join station_materials m on m.id = r.material_id
    left join purchase_orders o on o.id = r.gf_order_id and o.plant_id = r.plant_id
    where r.plant_id = ${plantId}
      and (r.status not in ('arrived', 'short', 'not_needed') or coalesce(r.status_at, r.created_at) >= now() - make_interval(days => ${DONE_DAYS}))
    order by r.created_at desc limit 300
  `;
  const dismissed = await sql<{ line_id: number | string; request_id: string }>`select line_id, request_id from purchase_dismissed where plant_id = ${plantId}`;
  const notFor = new Set(dismissed.filter((d) => d.request_id).map((d) => `${d.request_id}:${Number(d.line_id)}`));
  const hidden = new Set(dismissed.filter((d) => !d.request_id).map((d) => Number(d.line_id)));
  const byLine = new Map(lines.map((l) => [l.lineId, l]));
  const linked = new Set(rows.filter((r) => r.po_line_id !== null).map((r) => Number(r.po_line_id)));
  const station = (id: string) => member.stageNames.find((s) => s.id === id)?.name || centerName(id);

  const { viewUrl } = await blobServer();
  const out: PurchaseRequestRow[] = rows.map((r) => {
    const status: RequestStatus = isRequestStatus(r.status) ? r.status : "open";
    const item = itemOf(r.hash_item);
    const line = r.po_line_id === null ? undefined : byLine.get(Number(r.po_line_id));
    const po =
      r.po_line_id === null
        ? null
        : line
          ? { ...lineView(line, prices), found: true }
          : {
              lineId: Number(r.po_line_id),
              number: Number(r.po_number) || 0,
              date: r.po_date,
              due: r.po_due,
              itemKey: item?.key ?? "",
              itemName: item?.name ?? "",
              details: "",
              qty: Number(r.po_qty) || 0,
              open: 0,
              received: Number(r.po_received) || 0,
              state: "ordered" as LineState,
              supplier: "",
              price: 0,
              currency: "",
              found: false,
            };
    const suggestion =
      status === "open" && prices
        ? suggestLine({ id: r.id, itemKey: item?.key ?? null, createdAt: r.created_at }, lines, (lineId) => notFor.has(`${r.id}:${lineId}`))
        : null;
    return {
      id: r.id,
      centerId: r.center_id,
      center: station(r.center_id),
      material: r.name,
      photo: viewUrl(r.photo),
      qty: Number(r.qty),
      by: r.by,
      createdAt: r.created_at,
      status,
      statusText: STATUS_HE[status],
      statusBy: r.status_by_name,
      statusAt: r.status_at ?? "",
      note: r.status_note,
      item,
      po,
      late: isLate(status, po?.due ?? null, today, r.gf_supplier_date),
      supplierDate: r.gf_supplier_date ?? "",
      suggestion: suggestion ? lineView(suggestion, prices) : null,
      gfOrder: r.gf_order_id && r.gf_status ? { id: r.gf_order_id, number: poNumberText(r.gf_number === null ? null : Number(r.gf_number)), status: r.gf_status } : null,
    };
  });
  const open = out.filter((r) => r.status === "open");
  const waiting = out.filter((r) => WAITING_STATUSES.includes(r.status)).sort((a, b) => Number(b.late) - Number(a.late) || (lateDue(a.po?.due, a.supplierDate) ?? "9").localeCompare(lateDue(b.po?.due, b.supplierDate) ?? "9"));
  const done = out.filter((r) => FINAL_STATUSES.includes(r.status));
  const openByKey = new Map<string, PurchaseRequestRow>();
  for (const r of open) if (r.item?.key && !openByKey.has(r.item.key.toUpperCase())) openByKey.set(r.item.key.toUpperCase(), r);
  const unlinked = prices
    ? unlinkedLines(lines, linked, hidden, today)
        .slice(0, 60)
        .map((l) => {
          const hit = openByKey.get(l.itemKey.toUpperCase());
          return { ...lineView(l, prices), hint: hit ? `דומה לבקשה פתוחה: ${hit.material} · ${hit.center}` : null };
        })
    : [];
  return {
    hash,
    open,
    waiting,
    done,
    unlinked,
    openChoices: open.map((r) => ({ id: r.id, label: `${r.material} · ${r.center} · ${r.qty.toLocaleString("he-IL")}` })),
    canLink: prices,
    orders: prices ? (await (await ordersServer()).listOrders(sql, plantId)).map((o) => ({ ...o, numberText: poNumberText(o.number), statusText: ORDER_STATUS_HE[o.status] })) : [],
    receipts: await (await import("@/modules/purchasing/server/receive.server")).recentReceipts(sql, plantId),
    invoices: prices ? await (await import("@/modules/purchasing/server/invoices.server")).listInvoices(sql, plantId) : [],
    closures: await (await import("@/modules/purchasing/server/closures.server")).listClosures(sql, plantId),
  };
}

type PurchasingRead = { ok: true; lines: PurchaseLine[]; at: string } | { ok: false; error: string; offline: boolean };

/** שואל את הסוכן ומחכה (מסך "רכש היום"). התשובה גם נשמרת ומעדכנת בקשות */
async function readPurchasing(plantId: string, userId: string): Promise<PurchasingRead> {
  const hq = await import("@/lib/mes/hash-query.server");
  const pur = await import("@/modules/purchasing/server/apply.server");
  const seen = await hq.hashAgentSeen(plantId);
  const { hashAgentOnline } = await import("@/lib/mes/rules/hash-query");
  if (!hashAgentOnline(new Date(), seen?.at ?? null)) return { ok: false, error: "חשבשבת לא מחובר", offline: true };
  const params = { kind: "purchasing", from: pur.purchasingFrom() } as const;
  const id = await hq.enqueueHashQuery(plantId, userId, params, { all: true });
  const { answer } = await hq.awaitHashAnswer(id, userId, await hq.answerWaitMs(plantId));
  if (!answer) return { ok: false, error: "חשבשבת לא ענתה בזמן", offline: false };
  if (!answer.ok) return { ok: false, error: `חשבשבת: ${answer.error}`, offline: false };
  const { lines, receipts, invoices } = shapeHashAnswer(params, answer.data, israelYmd()) as HashAnswers["purchasing"];
  const at = new Date().toISOString();
  await pur.applyPurchasing(plantId, lines, { at, receipts, invoices });
  return { ok: true, lines, at };
}

/** read: לשאול את הסוכן ולחכות (רענון). בלי read: מהקריאה האחרונה, מיד */
export const purchaseToday = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ read: obj(input).read === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PurchaseToday>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requirePurchasing(member);
      if (!canManual(member)) throw new MesError("רכש — לבעלים, לאדמיניסטרציה ולמנהל הייצור");
      const sql = await getSql();
      // מנהל הייצור לא שואל את חשבשבת: הזמנות מספקים רק לבעלים ולאדמיניסטרציה
      if (data.read && hasRole(member, "admin")) {
        const got = await readPurchasing(member.plantId, member.userId);
        if (got.ok) return buildView(sql, member, got.lines, { state: "ok", error: "", at: got.at });
        const last = await snapshot(sql, member.plantId);
        return buildView(sql, member, last.lines, { state: got.offline ? "offline" : "error", error: got.error, at: last.at });
      }
      const last = await snapshot(sql, member.plantId);
      return buildView(sql, member, hasRole(member, "admin") ? last.lines : [], { state: last.at ? "ok" : "none", error: "", at: last.at });
    }),
  );

async function requestRow(sql: Sql, plantId: string, id: string) {
  const r = (
    await sql<{ id: string; center_id: string; name: string; status: string; created_at: string; requested_by_name: string; po_line_id: number | string | null }>`
      select r.id, r.center_id, m.name, r.status, r.created_at::text as created_at, r.requested_by_name, r.po_line_id
      from material_requests r join station_materials m on m.id = r.material_id where r.id = ${id} and r.plant_id = ${plantId}
    `
  )[0];
  if (!r) throw new MesError("הבקשה לא נמצאה");
  return r;
}

/** שיוך בקשה לשורה בהזמנה (מהקריאה האחרונה של הסוכן). הסטטוס נקבע מהשורה מיד */
export const purchaseLink = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { requestId: str(o.requestId, 60), lineId: num(o.lineId) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ status: RequestStatus }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requirePurchasing(member);
      requireLink(member);
      const sql = await getSql();
      const r = await requestRow(sql, member.plantId, data.requestId);
      if (FINAL_STATUSES.includes(r.status as RequestStatus) && r.status !== "not_needed") throw new MesError("הבקשה כבר הגיעה");
      const line = (await snapshot(sql, member.plantId)).lines.find((l) => l.lineId === data.lineId);
      if (!line) throw new MesError("ההזמנה לא נמצאה בקריאה האחרונה מחשבשבת. רעננו ונסו שוב");
      const pur = await import("@/modules/purchasing/server/apply.server");
      const by = { id: member.userId, name: member.displayName };
      await pur.logEvent(sql, member.plantId, r.id, by, "link", { line: line.lineId, number: line.number, itemKey: line.itemKey });
      await pur.applyLine(sql, member.plantId, { ...r, status: r.status === "not_needed" ? "open" : r.status }, line, by);
      const now = (await sql<{ status: RequestStatus }>`select status from material_requests where id = ${r.id} and plant_id = ${member.plantId}`)[0]!;
      return { status: now.status };
    }),
  );

/** ביטול שיוך: הבקשה חוזרת לפתוחה */
export const purchaseUnlink = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ requestId: str(obj(input).requestId, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requirePurchasing(member);
      requireLink(member);
      const sql = await getSql();
      const r = await requestRow(sql, member.plantId, data.requestId);
      if (r.po_line_id === null) throw new MesError("הבקשה לא משויכת להזמנה");
      await sql`
        update material_requests set po_line_id = null, po_doc_id = null, po_number = null, po_date = null, po_due = null, po_qty = null, po_received = null
        where id = ${r.id} and plant_id = ${member.plantId}
      `;
      const pur = await import("@/modules/purchasing/server/apply.server");
      await pur.setStatus(sql, member.plantId, r.id, "open", { id: member.userId, name: member.displayName }, "", { from: r.status, unlinked: Number(r.po_line_id) });
      await pur.closeShortfallTasks(sql, member.plantId, r.id);
      return { ok: true as const };
    }),
  );

/** "לא קשור": הצעה לבקשה (requestId), או הזמנה שתרד מ"נמצא בחשבשבת בלי בקשה" (בלי requestId) */
export const purchaseDismiss = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { requestId: str(o.requestId, 60), lineId: num(o.lineId) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requirePurchasing(member);
      requireLink(member);
      if (!data.lineId) throw new MesError("חסרה שורה");
      const sql = await getSql();
      if (data.requestId) await requestRow(sql, member.plantId, data.requestId);
      await sql`
        insert into purchase_dismissed (plant_id, line_id, request_id, by_id) values (${member.plantId}, ${data.lineId}, ${data.requestId}, ${member.userId})
        on conflict do nothing
      `;
      if (data.requestId) {
        const pur = await import("@/modules/purchasing/server/apply.server");
        await pur.logEvent(sql, member.plantId, data.requestId, { id: member.userId, name: member.displayName }, "dismiss", { line: data.lineId });
      }
      return { ok: true as const };
    }),
  );

/** סימון ידני: לא צריך / פתיחה מחדש / הגיע. גם למנהל הייצור */
export const purchaseSetStatus = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { requestId: str(o.requestId, 60), status: str(o.status, 20), note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requirePurchasing(member);
      if (!canManual(member)) throw new MesError("רכש — לבעלים, לאדמיניסטרציה ולמנהל הייצור");
      if (data.status !== "not_needed" && data.status !== "open" && data.status !== "arrived") throw new MesError("סטטוס לא מוכר");
      const sql = await getSql();
      const r = await requestRow(sql, member.plantId, data.requestId);
      if (r.status === data.status) return { ok: true as const };
      // פתיחה מחדש של בקשה משויכת: השיוך נשאר, והסטטוס חוזר מהקריאה הבאה. לכן "פתוחה" רק לבקשה בלי שיוך
      if (data.status === "open" && r.po_line_id !== null) throw new MesError("הבקשה משויכת להזמנה. בטלו את השיוך קודם");
      const pur = await import("@/modules/purchasing/server/apply.server");
      const note = data.status === "arrived" ? data.note || "סומן ידנית" : data.note;
      await pur.setStatus(sql, member.plantId, r.id, data.status, { id: member.userId, name: member.displayName }, note, { from: r.status, manual: true });
      if (data.status === "arrived" || data.status === "not_needed") await pur.closeShortfallTasks(sql, member.plantId, r.id);
      return { ok: true as const };
    }),
  );

/** שורה ביומן, בעברית */
export function eventText(action: string, d: Record<string, unknown>): string {
  const no = d.number ? ` ${String(d.number)}` : "";
  if (action === "link") return `שויכה להזמנה${no}`;
  if (action === "dismiss") return "הצעת שיוך סומנה לא קשורה";
  if (action.startsWith("status:")) {
    const s = action.slice(7);
    const text = isRequestStatus(s) ? STATUS_HE[s] : s;
    const qty = d.qty !== undefined && (s === "partial" || s === "short") ? ` · ${String(d.received)} מתוך ${String(d.qty)}` : "";
    const note = d.note ? ` · ${String(d.note)}` : "";
    return `${text}${qty}${d.manual ? " (ידני)" : ""}${note}`;
  }
  return action;
}

/** היומן של בקשה (בעלים ואדמיניסטרציה) */
export const purchaseEvents = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 60))
  .middleware([authMiddleware])
  .handler(async ({ data: requestId, context }): Promise<Result<{ at: string; by: string; text: string }[]>> =>
    settle(async () => {
      const member = await requireMember(context.userId);
      requirePurchasing(member);
      requireLink(member);
      const sql = await getSql();
      const rows = await sql<{ at: string; by_name: string; action: string; detail: Record<string, unknown> | string }>`
        select at::text as at, by_name, action, detail from material_request_events where plant_id = ${member.plantId} and request_id = ${requestId} order by at, id
      `;
      return rows.map((e) => ({ at: e.at, by: e.by_name, text: eventText(e.action, typeof e.detail === "string" ? (JSON.parse(e.detail) as Record<string, unknown>) : e.detail) }));
    }),
  );

// ───────────── הזמנות רכש ב־GOLD FLOW (חלק 2): בעלים ואדמיניסטרציה ─────────────

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const dateOrNull = (v: unknown) => (typeof v === "string" && DATE.test(v) ? v : null);
const numIn = (v: unknown) => {
  const x = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(x) ? x : NaN;
};
const numOrNull = (v: unknown) => (v === null || v === undefined || v === "" ? null : Number.isFinite(numIn(v)) ? numIn(v) : null);

function headIn(v: unknown): OrderHeaderInput {
  const o = obj(v);
  // ערך לא מוכר לא עובר: הבדיקה (והשגיאה) בטיפול של השמירה, כמו כמות לא תקינה בשורה
  let urgency: Urgency = "regular";
  try {
    urgency = parseUrgency(o.urgency);
  } catch {
    urgency = "regular";
  }
  return { supplierKey: str(o.supplierKey, 30), supplierName: str(o.supplierName, 120), due: dateOrNull(o.due), note: str(o.note, 400), internalNote: str(o.internalNote, 400), urgency };
}

function linesIn(v: unknown): (OrderLineInput & { id?: string })[] {
  return (Array.isArray(v) ? v : []).slice(0, 61).map((x) => {
    const o = obj(x);
    return {
      // שורה קיימת שומרת את המזהה שלה (נייר לפקעות: קליטה וקישור לפקעות לפי השורה)
      id: str(o.id, 80) || undefined,
      itemKey: str(o.itemKey, 40),
      itemName: str(o.itemName, 200),
      details: str(o.details, 400),
      qty: numIn(o.qty),
      unit: str(o.unit, 10),
      price: Number.isFinite(numIn(o.price)) ? numIn(o.price) : 0,
      currency: str(o.currency, 10),
      due: dateOrNull(o.due),
      jobNo: str(o.jobNo, 40),
      requestId: str(o.requestId, 60) || null,
      lastPrice: numOrNull(o.lastPrice),
      lastCurrency: str(o.lastCurrency, 10) || null,
      lastNumber: numOrNull(o.lastNumber),
      lastDate: dateOrNull(o.lastDate),
    };
  });
}

export type OrderPage = OrderView & {
  numberText: string;
  statusText: string;
  /** חלק 4: למה אי אפשר לשלוח במייל (ריק — אפשר), והכתובות השמורות של הספק */
  send: { blockers: string[]; emails: string };
  check: OrderCheck;
  totals: { currency: string; total: number }[];
  events: { at: string; by: string; text: string }[];
  /** יומן השליחה לספק, החדש קודם (rules/send.ts sendLog), והאם הניסיון האחרון נכשל */
  sends: SendAttempt[];
  sendFailed: boolean;
  /** השידור לחשבשבת דרך הסוכן (מתג הבעלים) דולק */
  hashAuto: boolean;
};

const ORDER_EVENT_HE: Record<string, string> = {
  create: "נוצרה טיוטה",
  "choose-item": "נבחר פריט בשורה",
  save: "נשמרה",
  "edit-after-approval": "שונתה אחרי אישור — חזרה לטיוטה",
  approve: "אושרה",
  cancel: "בוטלה",
  "delete-draft": "הטיוטה נמחקה",
  file: "ירד קובץ לחשבשבת",
  sent: "נמסרה לספק",
  "send-failed": "השליחה לספק נכשלה",
  "hash-verified": "נמצאה בחשבשבת וזהה",
  "hash-mismatch": "נמצאה בחשבשבת עם פער",
  "hash-queued": "נכנסה לתור לשידור לחשבשבת",
  "hash-sent": "נכתבה לתיקיית הקליטה של חשבשבת",
  "hash-imported": "נקלטה בחשבשבת",
  "hash-failed": "לא נקלטה בחשבשבת",
  "hash-duplicate": "חשבשבת: המסמך כבר קיים (פסילת כפילות) — לא נשלח שוב",
  urgency: "רמת הדחיפות שונתה",
  "supplier-date": "תאריך שאישר הספק",
};

async function orderPage(sql: Sql, plantId: string, id: string): Promise<OrderPage> {
  const o = await (await ordersServer()).loadOrder(sql, plantId, id);
  const events = await (await ordersServer()).orderEvents(sql, plantId, id);
  const { sendState } = await import("@/modules/purchasing/server/send.server");
  const sends = sendLog(events);
  return {
    ...o,
    numberText: poNumberText(o.number),
    statusText: ORDER_STATUS_HE[o.status],
    send: await sendState(sql, plantId, o),
    check: await (await ordersServer()).checkFor(sql, plantId, o),
    totals: totalsByCurrency(o.lines),
    events: events.map((e) => {
      const d = typeof e.detail === "string" ? (JSON.parse(e.detail) as Record<string, unknown>) : e.detail;
      const extra =
        e.action === "approve" && d.number
          ? ` · ${poNumberText(Number(d.number))}`
          : e.action === "cancel" && d.reason
            ? ` · ${String(d.reason)}`
            : e.action === "supplier-date"
              ? ` · ${d.to ? `${String(d.from ?? "") ? `${String(d.from)} ← ` : ""}${String(d.to)}${d.late ? ` · מאוחר מהתאריך המבוקש (${String(d.requested ?? "")})` : ""}` : "בוטל"}`
            : e.action === "urgency" && d.to
              ? ` · ${URGENCY_HE[d.to as Urgency] ?? String(d.to)}`
            : (e.action === "hash-mismatch" && d.diff) || (e.action === "hash-failed" && d.why)
              ? ` · ${String(d.diff ?? d.why)}`
              : e.action === "hash-imported"
                ? ` · מזהה ${String(d.stock)}${d.before ? " (נמצאה שם עוד לפני השידור — לא נשלחה שוב)" : ""}`
                : e.action === "hash-queued" && d.why === "manual"
                  ? " · ביד"
              : e.action === "sent"
                ? ` · ${d.via === "mail" ? `מייל ל־${(d.to as string[] | undefined)?.join(", ") ?? ""}` : String(d.label ?? d.via)}${d.note ? ` · ${String(d.note)}` : ""}`
                : e.action === "send-failed"
                  ? ` · ${(d.to as string[] | undefined)?.join(", ") ?? ""}${d.why ? ` · ${String(d.why)}` : ""}`
                  : "";
      return { at: e.at, by: e.by_name, text: `${ORDER_EVENT_HE[e.action] ?? e.action}${extra}` };
    }),
    sends,
    sendFailed: lastSendFailed(sends),
    hashAuto: await (await import("@/modules/purchasing/server/hash-send.server")).hashAutoOn(sql, plantId),
  };
}

async function orderMember(userId: string) {
  const member = await requireMember(userId);
  requirePurchasing(member);
  requireLink(member);
  return member;
}

export const purchaseOrder = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 60))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<OrderPage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      return orderPage(await getSql(), member.plantId, id);
    }),
  );

/** תאריך שאישר הספק (רישום בלבד): נקבע או מתבטל ("") בהזמנה מאושרת, בלי אישור מחדש. מי שמטפל בהזמנות רכש */
export const purchaseSupplierDate = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60), date: str(obj(input).date, 12) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderPage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const { setSupplierDate } = await import("@/modules/purchasing/server/orders.server");
      await setSupplierDate(sql, member, data.id, data.date);
      return orderPage(sql, member.plantId, data.id);
    }),
  );

/** טיוטה מבקשות פתוחות שנבחרו (ספק אחד), או טיוטה ריקה */
export const purchaseDraft = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { requestIds: (Array.isArray(o.requestIds) ? o.requestIds : []).map((x) => str(x, 60)).filter(Boolean).slice(0, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const id = data.requestIds.length ? await (await ordersServer()).draftFromRequests(sql, member, data.requestIds) : await (await ordersServer()).newDraft(sql, member);
      return { id };
    }),
  );

/** בחירה בשורה: אפשרות מהבקשה, או פריט שנמצא בחיפוש. save: "להבא שמור" */
export const purchaseChooseItem = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 60), lineId: str(o.lineId, 80), itemKey: str(o.itemKey, 40), save: o.save !== false };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderPage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      await (await ordersServer()).chooseLineItem(sql, member, data.id, data.lineId, data.itemKey, data.save);
      return orderPage(sql, member.plantId, data.id);
    }),
  );

/** חיפוש בפריטים שהוזמנו בחצי השנה, לפי קוד או שם */
export const purchaseSearchItems = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ q: str(obj(input).q, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }) =>
    settle(async () => {
      const member = await orderMember(context.userId);
      return (await ordersServer()).searchPurchased(await getSql(), member.plantId, data.q);
    }),
  );

export const purchaseOrderSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    let badUrgency = false;
    try {
      parseUrgency(obj(o.head).urgency);
    } catch {
      badUrgency = true;
    }
    return { id: str(o.id, 60), head: headIn(o.head), lines: linesIn(o.lines), badUrgency };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderPage & { reapprove: boolean }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      if (data.badUrgency) throw new MesError("רמת דחיפות לא מוכרת");
      const sql = await getSql();
      for (const [i, l] of data.lines.entries()) if (!Number.isFinite(l.qty)) throw new MesError(`שורה ${i + 1}: כמות לא תקינה`);
      const { reapprove } = await (await ordersServer()).saveOrder(sql, member, data.id, data.head, data.lines);
      return { ...(await orderPage(sql, member.plantId, data.id)), reapprove };
    }),
  );

/** אישור (בעלים או אדמיניסטרציה, בעלים 12.11: "בהתחלה הכל באישורי או אדמיניסטרציה") */
export const purchaseApprove = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderPage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const { queued } = await (await ordersServer()).approveOrder(sql, member, data.id);
      // המתג דולק: ההזמנה בתור — מעירים את הסוכן בשרת חשבשבת (אחרי שהאישור נשמר)
      if (queued) await (await import("@/lib/mes/hash-sync-flag")).wantHashSync(member.plantId);
      // קבלן משנה (חלק 7): האישור ממלא את המחיר לכל מוצר — לפעם הבאה
      await (await import("@/modules/purchasing/server/subcontract.server")).learnFromOrder(sql, member.plantId, data.id, member.displayName);
      return orderPage(sql, member.plantId, data.id);
    }),
  );

export const purchaseCancel = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 60), reason: str(o.reason, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ deleted: boolean }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      return (await ordersServer()).cancelOrder(await getSql(), member, data.id, data.reason);
    }),
  );

// ───────────── חלק 3: קובץ לחשבשבת ─────────────

/** לבדיקות: שערים בלי בנק ישראל (גם לשידור דרך הסוכן) */
export function usePoRates(fn: RateSource | null) {
  setRateSource(fn);
}

/** שער בנק ישראל ליום ההזמנה (או היום האחרון שפורסם לפניו) לכל מטבע חוץ — אותו מקור של השידור דרך הסוכן */
async function ratesFor(currencies: string[], date: string): Promise<Record<string, number>> {
  return (await hashSendServer()).poRates(currencies, date);
}

/** IMOVEIN.DOC + IMOVEIN.PRM (cp1255, base64) להזמנה מאושרת */
export const purchaseOrderFile = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ doc: string; prm: string; number: string }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const o = await (await ordersServer()).loadOrder(sql, member.plantId, data.id);
      const rates = await (await hashSendServer()).poRates((await hashSendServer()).foreignOf(o), o.docDate ?? "");
      const file = await (await ordersServer()).orderFile(sql, member, data.id, rates);
      const { encode1255 } = await import("@/lib/mes/hashavshevet");
      const b64 = (text: string) => Buffer.from(encode1255(text)).toString("base64");
      return { doc: b64(file.doc), prm: b64(file.prm), number: poNumberText(file.number) };
    }),
  );

/** "שידור לחשבשבת" ביד (בעלים / אדמיניסטרציה): הזמנה מאושרת מלפני המתג, או שנכשלה והבעיה תוקנה בחשבשבת */
export const purchaseHashSend = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderPage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      await (await import("@/modules/purchasing/server/hash-send.server")).queueByHand(sql, member, data.id);
      await (await import("@/lib/mes/hash-sync-flag")).wantHashSync(member.plantId);
      return orderPage(sql, member.plantId, data.id);
    }),
  );

// ───────────── חלק 4: PDF, מייל לספק, הגדרות ─────────────

export const purchaseOrderPdf = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ pdf: string; name: string }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const o = await (await ordersServer()).loadOrder(sql, member.plantId, data.id);
      const { orderPdf } = await import("@/modules/purchasing/server/send.server");
      const pdf = await orderPdf(sql, member.plantId, o);
      return { pdf: Buffer.from(pdf).toString("base64"), name: `PO-${poNumberText(o.number).replace("/", "-")}.pdf` };
    }),
  );

/** מייל לספק (בעלים / אדמיניסטרציה). התנאים — בשרת (rules/send.ts) */
export const purchaseSend = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 60), emails: str(o.emails, 600) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderPage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const { sendOrderMail } = await import("@/modules/purchasing/server/send.server");
      await sendOrderMail(sql, member, data.id, data.emails);
      return orderPage(sql, member.plantId, data.id);
    }),
  );

export const purchaseMarkSent = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 60), via: str(o.via, 20), note: str(o.note, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderPage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const { SENT_VIA } = await import("@/modules/purchasing/rules/send");
      if (!(SENT_VIA as readonly string[]).includes(data.via)) throw new MesError("דרך מסירה לא מוכרת");
      const sql = await getSql();
      const { markSent } = await import("@/modules/purchasing/server/send.server");
      await markSent(sql, member, data.id, data.via as "phone", data.note);
      return orderPage(sql, member.plantId, data.id);
    }),
  );

export type PurchaseSettingsView = { mailOn: boolean; hashAuto: boolean; mailSuppliers: string; letterhead: string; confirmText: string; updatedAt: string; updatedBy: string };

async function ownerMember(userId: string) {
  const member = await requireMember(userId);
  requirePurchasing(member);
  if (!hasRole(member, "owner")) throw new MesError("הגדרות הרכש — לבעלים בלבד");
  return member;
}

export const purchaseSettingsGet = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PurchaseSettingsView>> =>
    settle(async () => {
      const member = await ownerMember(context.userId);
      const { loadSettings } = await import("@/modules/purchasing/server/send.server");
      const s = await loadSettings(await getSql(), member.plantId);
      return { ...s, mailSuppliers: s.mailSuppliers.join(", ") };
    }),
  );

/** המתג, רשימת הספקים שמקבלים מייל, ראש המסמך — בעלים בלבד (בעלים 4.11: "המייל הראשון לספק — רק במילה שלי") */
export const purchaseSettingsSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { mailOn: o.mailOn === true, hashAuto: o.hashAuto === true, mailSuppliers: str(o.mailSuppliers, 2000), letterhead: str(o.letterhead, 1000), confirmText: str(o.confirmText, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PurchaseSettingsView>> =>
    settle(async () => {
      const member = await ownerMember(context.userId);
      const { parseKeys } = await import("@/modules/purchasing/rules/send");
      const { loadSettings, saveSettings } = await import("@/modules/purchasing/server/send.server");
      const sql = await getSql();
      await saveSettings(sql, member, { mailOn: data.mailOn, hashAuto: data.hashAuto, mailSuppliers: parseKeys(data.mailSuppliers), letterhead: data.letterhead, confirmText: data.confirmText });
      const s = await loadSettings(sql, member.plantId);
      return { ...s, mailSuppliers: s.mailSuppliers.join(", ") };
    }),
  );

// ───────────── חלק 5: קבלת סחורה (המחסנאי בטלפון) ─────────────

/** מחסנאי (הרשאה בכרטיס העובד, גם למשתמש של ספק חיצוני — אמג'ד, ג.ר), אדמיניסטרציה, מנהל הייצור. הבעלים תמיד */
function canReceive(member: Member) {
  return hasRole(member, "admin", "production") || hasGrant(member, "purchasing.receive");
}

async function receiveMember(userId: string) {
  const member = await requireMember(userId, { partner: true });
  requirePurchasing(member);
  if (!canReceive(member)) throw new MesError("קבלת סחורה — למחסנאי, לאדמיניסטרציה ולמנהל הייצור");
  return member;
}

export type ReceiveToday = {
  pos: OpenPo[];
  at: string | null;
  hash: { state: "ok" | "offline" | "error" | "none"; error: string };
  recent: Awaited<ReturnType<typeof recentReceipts>>;
  /** בעלים ואדמיניסטרציה: קובץ ת.מ. רכש לחשבשבת */
  canFile: boolean;
};

/** ההזמנות הפתוחות (בלי מחירים) והקבלות האחרונות. read: לקרוא מחשבשבת קודם (המחסנאי לוחץ "רענון") */
export const receiveToday = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ read: obj(input).read === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ReceiveToday>> =>
    settle(async () => {
      const member = await receiveMember(context.userId);
      let hash: ReceiveToday["hash"] = { state: "none", error: "" };
      if (data.read) {
        const got = await readPurchasing(member.plantId, member.userId);
        hash = got.ok ? { state: "ok", error: "" } : { state: got.offline ? "offline" : "error", error: got.error };
      }
      const sql = await getSql();
      const { openOrders, recentReceipts: recent } = await import("@/modules/purchasing/server/receive.server");
      const open = await openOrders(sql, member.plantId);
      if (hash.state === "none" && open.at) hash = { state: "ok", error: "" };
      return { pos: open.pos, at: open.at, hash, recent: await recent(sql, member.plantId), canFile: hasRole(member, "admin") };
    }),
  );

/** מה שנקרא מהתעודה (חלק 6) כמו שהמסך שלח — מידע בלבד, נשמר עם הקבלה ומוסיף אזהרות */
function noteReadIn(v: unknown): ReceiptNote | null {
  if (!v || typeof v !== "object") return null;
  const o = obj(v);
  const qty: Record<number, number> = {};
  for (const [k, x] of Object.entries(obj(o.qty)).slice(0, 60)) {
    const n = Number(x);
    if (Number(k) > 0 && Number.isFinite(n) && n >= 0) qty[Number(k)] = n;
  }
  return {
    noteNumber: str(o.noteNumber, 30),
    date: dateOrNull(o.date) ?? "",
    supplierName: str(o.supplierName, 80),
    supplierOk: o.supplierOk === true ? true : o.supplierOk === false ? false : null,
    qty,
    extra: (Array.isArray(o.extra) ? o.extra : []).slice(0, 10).map((x) => str(x, 160)).filter(Boolean),
    lines: (Array.isArray(o.lines) ? o.lines : []).slice(0, 60).map((x) => {
      const l = obj(x);
      const lineId = Number(l.lineId);
      const qty = Number(l.qty);
      return {
        code: str(l.code, 60),
        name: str(l.name, 200),
        qty: Number.isFinite(qty) && qty >= 0 ? qty : 0,
        lineId: Number.isInteger(lineId) && lineId > 0 ? lineId : null,
        by: l.by === "memory" ? ("memory" as const) : l.by === "match" ? ("match" as const) : ("" as const),
      };
    }),
  };
}

/** אישור קבלה: הכמויות מול ההזמנה, צילום תעודת הספק, מספר התעודה */
export const receiveSubmit = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const photo = typeof o.photo === "string" ? o.photo : "";
    if (photo.length > 4_000_000) throw new MesError("הצילום גדול מדי");
    return {
      poNumber: num(o.poNumber),
      supplierKey: str(o.supplierKey, 20),
      lines: (Array.isArray(o.lines) ? o.lines : []).slice(0, 60).map((x) => {
        const l = obj(x);
        return { lineId: num(l.lineId), qty: Number(l.qty) };
      }),
      noteNumber: str(o.noteNumber, 40),
      photo,
      note: str(o.note, 300),
      noteRead: noteReadIn(o.noteRead),
      // השיוך שאושר לכל שורה בתעודה (null = לא בהזמנה) — מלמד את הזיכרון של הספק
      pairs: Array.isArray(o.pairs)
        ? o.pairs.slice(0, 60).map((x) => {
            const n = Number(x);
            return x === null || !Number.isInteger(n) || n <= 0 ? null : n;
          })
        : undefined,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; number: string; warn: string[] }>> =>
    settle(async () => {
      const member = await receiveMember(context.userId);
      const { receive } = await import("@/modules/purchasing/server/receive.server");
      const { receiptNumberText } = await import("@/modules/purchasing/rules/receipt");
      const done = await receive(await getSql(), member, data);
      return { id: done.id, number: receiptNumberText(done.number), warn: done.check.warn };
    }),
  );

export const receiptGet = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 60))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<Omit<ReceiptView, never> & { canFile: boolean }>> =>
    settle(async () => {
      const member = await receiveMember(context.userId);
      const { loadReceipt } = await import("@/modules/purchasing/server/receive.server");
      // בלי מחירים (priced) — גם למי שרשאי: הקובץ נבנה בשרת
      const { priced: _priced, ...r } = await loadReceipt(await getSql(), member.plantId, id);
      return { ...r, canFile: hasRole(member, "admin") };
    }),
  );

/** קובץ ת.מ. רכש (קוד 23) לקבלה — בעלים ואדמיניסטרציה. איש ה־IT לשעבר קולט: זמני לניסיון, קבוע למסמך אמיתי */
export const receiptFile = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ doc: string; prm: string; number: string }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const { loadReceipt, receiptFileText } = await import("@/modules/purchasing/server/receive.server");
      const r = await loadReceipt(sql, member.plantId, data.id);
      const foreign = [...new Set(r.priced.map((p) => p.currency).filter((c) => c && c !== 'ש"ח'))];
      const rates = await ratesFor(foreign, r.at.slice(0, 10));
      const file = await receiptFileText(sql, member, data.id, rates);
      const { encode1255 } = await import("@/lib/mes/hashavshevet");
      const { receiptNumberText } = await import("@/modules/purchasing/rules/receipt");
      const b64 = (text: string) => Buffer.from(encode1255(text)).toString("base64");
      return { doc: b64(file.doc), prm: b64(file.prm), number: receiptNumberText(file.number) };
    }),
  );

// ───────────── חלק 6: קריאת תעודה, חשבוניות ספק, סגירת יתרה ─────────────

/** המחסנאי צילם את תעודת הספק: קריאה ב־AI מול ההזמנה (הצעה בלבד — למילוי מוקדם במסך) */
export const receiveReadNote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const photo = typeof o.photo === "string" ? o.photo : "";
    if (photo.length > 4_000_000) throw new MesError("הצילום גדול מדי");
    return { photo, poNumber: num(o.poNumber), supplierKey: str(o.supplierKey, 20) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ReceiptNote>> =>
    settle(async () => {
      const member = await receiveMember(context.userId);
      const { readNoteFor } = await import("@/modules/purchasing/server/receive.server");
      return readNoteFor(await getSql(), member, data);
    }),
  );

/** בקשה לסגור יתרה בשורה (המחסנאי / המשרד). בעלים ואדמיניסטרציה — מאושרת מיד */
export const closureRequest = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { baseLineId: num(o.baseLineId), reason: str(o.reason, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; status: string }>> =>
    settle(async () => {
      const member = await receiveMember(context.userId);
      const { requestClosure } = await import("@/modules/purchasing/server/closures.server");
      return requestClosure(await getSql(), member, data);
    }),
  );

export const closureDecide = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 60), approve: o.approve === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const { decideClosure } = await import("@/modules/purchasing/server/closures.server");
      await decideClosure(await getSql(), member, data.id, data.approve);
      return { ok: true as const };
    }),
  );

export type InvoicePage = InvoiceView & { candidates: InvoiceCandidate[]; suppliers: { key: string; name: string }[] };

async function invoicePage(sql: Sql, plantId: string, id: string): Promise<InvoicePage> {
  const inv = await import("@/modules/purchasing/server/invoices.server");
  const v = await inv.loadInvoice(sql, plantId, id);
  const suppliers = await sql<{ key: string; name: string }>`
    select supplier_key as key, max(supplier_name) as name from (
      select r.supplier_key, r.supplier_name from purchase_receipts r where r.plant_id = ${plantId}
      union all select o.supplier_key, o.supplier_name from purchase_orders o where o.plant_id = ${plantId}
      union all select p.supplier_key, p.supplier_name from purchase_subcontract_prices p where p.plant_id = ${plantId}
      union all select x->>'accountKey', x->>'accountName' from purchase_snapshot s, jsonb_array_elements(s.lines) x where s.plant_id = ${plantId}
    ) t where supplier_key <> '' group by supplier_key order by 2
  `;
  return { ...v, candidates: v.status === "draft" ? await inv.candidatesFor(sql, plantId, v.supplierKey, id) : [], suppliers };
}

/** העלאת חשבונית ספק (צילום / סריקה / PDF) — נקראת ומותאמת מיד. בעלים ואדמיניסטרציה */
export const invoiceUpload = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const data = typeof o.data === "string" ? o.data : "";
    if (data.length > 6_000_000) throw new MesError("הקובץ גדול מדי (עד כ־4.5MB)");
    return { data, name: str(o.name, 120) || "invoice" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; readError: string }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const { createInvoice } = await import("@/modules/purchasing/server/invoices.server");
      const got = await createInvoice(await getSql(), member, data);
      return { id: got.id, readError: got.readError };
    }),
  );

export const invoiceGet = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 60))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<InvoicePage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      return invoicePage(await getSql(), member.plantId, id);
    }),
  );

const SHEKEL_SIGN = "ש\"ח";

export const invoiceSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const h = obj(o.head);
    const kind = h.kind === "order" ? ("order" as const) : ("notes" as const);
    const n0 = (v: unknown) => (Number.isFinite(numIn(v)) ? numIn(v) : 0);
    return {
      id: str(o.id, 60),
      head: {
        kind,
        supplierKey: str(h.supplierKey, 30),
        invoiceNumber: str(h.invoiceNumber, 30),
        invoiceDate: dateOrNull(h.invoiceDate) ?? "",
        allocation: str(h.allocation, 20),
        currency: str(h.currency, 10) || SHEKEL_SIGN,
        subtotal: n0(h.subtotal),
        vat: n0(h.vat),
        total: n0(h.total),
        note: str(h.note, 400),
      },
      lines: (Array.isArray(o.lines) ? o.lines : []).slice(0, 60).map((x) => {
        const l = obj(x);
        return { itemKey: str(l.itemKey, 20), itemName: str(l.itemName, 100), readText: str(l.readText, 200), qty: n0(l.qty), price: n0(l.price), unit: str(l.unit, 5), base: str(l.base, 40) };
      }),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<InvoicePage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const { saveInvoice } = await import("@/modules/purchasing/server/invoices.server");
      await saveInvoice(sql, member.plantId, data.id, { head: data.head, lines: data.lines });
      return invoicePage(sql, member.plantId, data.id);
    }),
  );

/** התאמה מחדש (ספק שנבחר ביד), או קריאה מחדש של הקובץ */
export const invoiceRematch = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 60), reread: o.reread === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<InvoicePage & { how: string }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const { rematchInvoice } = await import("@/modules/purchasing/server/invoices.server");
      const how = await rematchInvoice(sql, member.plantId, data.id, { reread: data.reread });
      return { ...(await invoicePage(sql, member.plantId, data.id)), how };
    }),
  );

export const invoiceApprove = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<InvoicePage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const { approveInvoice } = await import("@/modules/purchasing/server/invoices.server");
      await approveInvoice(sql, member, data.id);
      return invoicePage(sql, member.plantId, data.id);
    }),
  );

export const invoiceCancel = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<InvoicePage>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const { cancelInvoice } = await import("@/modules/purchasing/server/invoices.server");
      await cancelInvoice(sql, member, data.id);
      return invoicePage(sql, member.plantId, data.id);
    }),
  );

/** קובץ חשבונית רכש (קוד 7) לחשבשבת — עוד לא נוסה שם: קודם "יבוא מסמכים למאגר זמני" */
export const invoiceFile = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ doc: string; prm: string; number: string }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const inv = await import("@/modules/purchasing/server/invoices.server");
      const v = await inv.loadInvoice(sql, member.plantId, data.id);
      const rates = await ratesFor(v.currency !== SHEKEL_SIGN ? [v.currency] : [], v.invoiceDate || israelYmd());
      const file = await inv.invoiceFileText(sql, member, data.id, rates);
      const { encode1255 } = await import("@/lib/mes/hashavshevet");
      const b64 = (text: string) => Buffer.from(encode1255(text)).toString("base64");
      return { doc: b64(file.doc), prm: b64(file.prm), number: file.numberText };
    }),
  );

// ───────────── חלק 7: מחירון קבלני משנה ─────────────

async function subSetup(sql: Sql, plantId: string): Promise<SubSetup> {
  const sub = await import("@/modules/purchasing/server/subcontract.server");
  return { ...(await sub.listSubPrices(sql, plantId)), items: await sub.learnedItems(sql, plantId) };
}

let subAsk: ((plantId: string, userId: string, key: string) => Promise<PurchasedItem[]>) | null = null;
/** לבדיקות: הרכש האחרון של פריט בלי הסוכן */
export function useSubAsk(fn: typeof subAsk) {
  subAsk = fn;
}

/** הרכש האחרון של מק"ט בחשבשבת — אותה שאלה לסוכן כמו בזיהוי פריט בבקשת חומר (purchased לפי מפתח, בלי הגבלת זמן) */
async function askPurchased(plantId: string, userId: string, key: string): Promise<PurchasedItem[]> {
  if (subAsk) return subAsk(plantId, userId, key);
  const hq = await import("@/lib/mes/hash-query.server");
  const { hashAgentOnline } = await import("@/lib/mes/rules/hash-query");
  const seen = await hq.hashAgentSeen(plantId);
  if (!hashAgentOnline(new Date(), seen?.at ?? null)) throw new MesError("חשבשבת לא מחובר — אי אפשר לשאול על רכש אחרון עכשיו");
  const params = { kind: "purchased", key } as const;
  const id = await hq.enqueueHashQuery(plantId, userId, params, { all: true });
  const { answer } = await hq.awaitHashAnswer(id, userId, await hq.answerWaitMs(plantId));
  if (!answer) throw new MesError("חשבשבת לא ענתה בזמן");
  if (!answer.ok) throw new MesError(`חשבשבת: ${answer.error}`);
  return (shapeHashAnswer(params, answer.data, israelYmd()) as HashAnswers["purchased"]).items;
}

/** טיוטה של קבלן משנה: מחיר לשורות בלי מחיר מהרכש האחרון בחשבשבת (רק מאותו ספק) */
export const subRefreshPrices = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OrderPage & { updated: number; asked: number }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const { refreshFromHash } = await import("@/modules/purchasing/server/subcontract.server");
      const got = await refreshFromHash(sql, member.plantId, data.id, (key) => askPurchased(member.plantId, member.userId, key));
      return { ...(await orderPage(sql, member.plantId, data.id)), ...got };
    }),
  );

export const subForgetItem = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { partnerId: str(o.partnerId, 80), centerId: str(o.centerId, 40), itemKey: str(o.itemKey, 30) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SubSetup>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      await (await import("@/modules/purchasing/server/subcontract.server")).forgetItem(sql, member.plantId, data);
      return subSetup(sql, member.plantId);
    }),
  );

export const subPrices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<SubSetup>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      return subSetup(await getSql(), member.plantId);
    }),
  );

export const subPriceSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const basis: "unit" | "thousand" | "sheet" = o.basis === "thousand" ? "thousand" : o.basis === "sheet" ? "sheet" : "unit";
    return {
      partnerId: str(o.partnerId, 80),
      centerId: str(o.centerId, 40),
      supplierKey: str(o.supplierKey, 30),
      supplierName: str(o.supplierName, 120),
      itemKey: str(o.itemKey, 30),
      itemName: str(o.itemName, 100),
      basis,
      price: Number.isFinite(numIn(o.price)) ? numIn(o.price) : NaN,
      currency: str(o.currency, 10) || SHEKEL_SIGN,
      active: o.active !== false,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SubSetup>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const sub = await import("@/modules/purchasing/server/subcontract.server");
      await sub.saveSubPrice(sql, member.plantId, member.displayName, data);
      return subSetup(sql, member.plantId);
    }),
  );

export const subPriceDelete = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SubSetup>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const sub = await import("@/modules/purchasing/server/subcontract.server");
      await sub.deleteSubPrice(sql, member.plantId, data.id);
      return subSetup(sql, member.plantId);
    }),
  );

// ───────────── קטלוג הפעולות לקבלני משנה (END166) ─────────────

type OpsView = import("@/modules/purchasing/server/operations.server").OperationsView;
type OpsPreview = { candidates: import("@/modules/purchasing/rules/operations").OperationCandidate[]; at: string | null };

async function opsView(sql: Sql, plantId: string): Promise<OpsView> {
  return (await import("@/modules/purchasing/server/operations.server")).operationsView(sql, plantId);
}

export const purchaseOps = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<OpsView>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      return opsView(await getSql(), member.plantId);
    }),
  );

export const purchaseOpSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const keys = Array.isArray(o.supplierKeys) ? o.supplierKeys.slice(0, 20).map((k) => str(k, 30)) : [];
    return {
      id: str(o.id, 60),
      code: str(o.code, 20),
      name: str(o.name, 100),
      supplierKeys: keys,
      centerId: str(o.centerId, 40),
      lastPrice: Number.isFinite(numIn(o.lastPrice)) ? numIn(o.lastPrice) : NaN,
      currency: str(o.currency, 10) || SHEKEL_SIGN,
      active: o.active !== false,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OpsView>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      await (await import("@/modules/purchasing/server/operations.server")).saveOperation(sql, member.plantId, member.displayName, data);
      return opsView(sql, member.plantId);
    }),
  );

export const purchaseOpDelete = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OpsView>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      await (await import("@/modules/purchasing/server/operations.server")).deleteOperation(sql, member.plantId, data.id);
      return opsView(sql, member.plantId);
    }),
  );

export const purchaseOpSupplierSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { supplierKey: str(o.supplierKey, 30), name: str(o.name, 120), remove: o.remove === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OpsView>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const ops = await import("@/modules/purchasing/server/operations.server");
      if (data.remove) await ops.deleteOpSupplier(sql, member.plantId, data.supplierKey);
      else await ops.saveOpSupplier(sql, member.plantId, data);
      return opsView(sql, member.plantId);
    }),
  );

/** מה אפשר לייבא מהרכש בחשבשבת (קריאה בלבד: ההזמנות שכבר נקראו) */
export const purchaseOpPreview = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<OpsPreview>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      return (await import("@/modules/purchasing/server/operations.server")).importPreview(await getSql(), member.plantId);
    }),
  );

export const purchaseOpImport = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { codes: Array.isArray(o.codes) ? o.codes.slice(0, 300).map((c) => str(c, 20)) : [] };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<OpsView & { imported: number }>> =>
    settle(async () => {
      const member = await orderMember(context.userId);
      const sql = await getSql();
      const imported = await (await import("@/modules/purchasing/server/operations.server")).importOperations(sql, member.plantId, member.displayName, data.codes);
      return { ...(await opsView(sql, member.plantId)), imported };
    }),
  );
