/**
 * מודול הרכש, חלק 7: קבלני משנה (בעלים 16.11: "טיוטה אוטומטית לקבלן משנה — כן"). פקע עברה לשלב של ספק חיצוני →
 * שורה בטיוטת הזמנה לספק (טיוטה פתוחה שנפתחה לבד לאותו ספק, או חדשה), במחיר מהמחירון (ספק × שלב). שום דבר לא יוצא:
 * הטיוטה ממשיכה באישור, קובץ לחשבשבת ו־PDF כמו כל הזמנה. נקרא מהשקע של הליבה (src/lib/mes/subcontract-hook.ts) אחרי שהמעבר נשמר.
 *
 * הכלל: שלב של ספק = כל המכונות הפעילות בו של אותו ספק (machines.partner_id). שלב מעורב לא פותח טיוטה — לא יודעים מי יעשה.
 * כל פקע ושלב — פעם אחת (purchase_subcontract_jobs), גם אחרי ביטול והחזרה.
 */
import type { Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { centerName } from "@/lib/mes/catalog";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { addWorkdays } from "@/lib/mes/rules/tasks";
import type { PurchasedItem } from "@/lib/mes/rules/material-match";
import { sameSupplier } from "@/modules/purchasing/rules/doc-read";
import { CURRENCIES, currencyOf, poNumberText } from "@/modules/purchasing/rules/order";
import { SHEKEL } from "@/modules/purchasing/rules/po-file";
import { sameKey, type PurchaseLine } from "@/modules/purchasing/rules/status";
import { logOrder } from "@/modules/purchasing/server/orders.server";

export type SubBasis = "unit" | "thousand" | "sheet";
export const BASIS_HE: Record<SubBasis, string> = { unit: "ליחידה", thousand: "לאלף יחידות", sheet: "לגיליון" };
/** יחידת המידה בשורה (עד 5 תווים בחשבשבת) */
export const BASIS_UNIT: Record<SubBasis, string> = { unit: "יח", thousand: "אלף", sheet: "גליון" };

export type SubPrice = {
  id: string;
  partnerId: string;
  partnerName: string;
  centerId: string;
  centerName: string;
  supplierKey: string;
  supplierName: string;
  itemKey: string;
  itemName: string;
  basis: SubBasis;
  price: number;
  currency: string;
  active: boolean;
  updatedBy: string;
  updatedAt: string;
};

const SYSTEM = { id: null, name: "GOLD FLOW" } as const;
const qtyText = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });

/** הכמות בשורה לפי בסיס המחיר */
export function subQty(basis: SubBasis, wo: { qty: number; qtyInSheets: boolean; perSheet: number }): number {
  const per = Math.max(1, wo.perSheet || 1);
  const units = wo.qtyInSheets ? wo.qty * per : wo.qty;
  const sheets = wo.qtyInSheets ? wo.qty : Math.ceil(wo.qty / per);
  if (basis === "sheet") return sheets;
  if (basis === "thousand") return Math.round((units / 1000) * 1000) / 1000;
  return units;
}

/** הספק של השלב: כל המכונות הפעילות בשלב שייכות לאותו ספק. אחרת "" */
export async function centerPartner(sql: Sql, plantId: string, centerId: string): Promise<string> {
  const rows = await sql<{ partner_id: string }>`select partner_id from machines where plant_id = ${plantId} and center_id = ${centerId} and active`;
  if (!rows.length) return "";
  const ids = new Set(rows.map((r) => r.partner_id));
  return ids.size === 1 ? (rows[0]!.partner_id ?? "") : "";
}

async function addTask(sql: Sql, plantId: string, id: string, title: string, line: string) {
  try {
    const due = addWorkdays(israelYmd(), 0, isBusinessDay);
    await sql`
      insert into tasks (id, plant_id, title, description, admin_note, status, priority, assignee_role, start_date, due_date, created_by, created_by_name)
      values (${id}, ${plantId}, ${title.slice(0, 200)}, ${line}, '', 'todo', 'normal', 'admin', ${due}::date, ${due}::date, '', 'GOLD FLOW')
      on conflict (id) do update set description = left(tasks.description || E'\n' || ${line}, 4000), status = 'todo'
    `;
  } catch (e) {
    console.error("[purchase-subcontract-task]", e instanceof Error ? e.message : e);
  }
}

export type SubSuggest = {
  supplierKey: string;
  supplierName: string;
  itemKey: string;
  itemName: string;
  unit: string;
  basis: SubBasis;
  price: number;
  currency: string;
  /** מאיפה המחיר — נכתב בהערה הפנימית של הטיוטה ובמשימה */
  from: string;
};

const unitBasis = (unit: string): SubBasis => (unit === "אלף" ? "thousand" : unit === "גליון" ? "sheet" : "unit");
const dayText = (ymd: string | null) => (ymd ? fmtDate(ymd) : "");

/** מפתחות החשבון בחשבשבת של הספק החיצוני: מה שנלמד באישורים, מהמחירון, ומהזמנות שבהן שם החשבון הוא של הספק (ג.ר — שני חשבונות) */
async function partnerAccounts(sql: Sql, plantId: string, partner: { id: string; name: string }, lines: PurchaseLine[]): Promise<{ key: string; name: string; at: string }[]> {
  const out = new Map<string, { key: string; name: string; at: string }>();
  const add = (key: string, name: string, at: string) => {
    if (!key) return;
    const k = key.trim().toUpperCase();
    const cur = out.get(k);
    if (!cur || at > cur.at) out.set(k, { key: key.trim(), name: name || cur?.name || "", at });
  };
  const learned = await sql<{ supplier_key: string; supplier_name: string; at: string }>`
    select i.supplier_key, i.supplier_name, max(i.updated_at)::text as at from purchase_subcontract_items i where i.plant_id = ${plantId} and i.partner_id = ${partner.id} group by i.supplier_key, i.supplier_name
    union all
    select p.supplier_key, p.supplier_name, max(p.updated_at)::text as at from purchase_subcontract_prices p where p.plant_id = ${plantId} and p.partner_id = ${partner.id} group by p.supplier_key, p.supplier_name
  `;
  for (const r of learned) add(r.supplier_key, r.supplier_name, r.at);
  for (const l of lines) if (sameSupplier({ supplierName: l.accountName, supplierTaxId: "" }, { name: partner.name }) === true) add(l.accountKey, l.accountName, l.date ?? "");
  return [...out.values()].sort((a, b) => b.at.localeCompare(a.at));
}

/**
 * המחיר לשורה של קבלן משנה (בעלים 17.11: "המערכת צריכה להציע משם לפי רכש אחרון"), מהטוב לפחות:
 * 1) מה שאושר בפעם הקודמת לאותו מוצר, ספק ושלב · 2) הרכש האחרון של המוצר מהספק בחשבשבת (ההזמנות מהקריאה האחרונה, ואז האינדקס
 * של זיהוי הפריטים) · 3) המחירון לפי שלב (שירות כללי) · 4) הספק ידוע בלי מחיר — שורה ב־0 לבדיקה. בלי ספק בחשבשבת — null.
 */
export async function suggestFor(sql: Sql, plantId: string, partner: { id: string; name: string }, centerId: string, wo: { itemCode: string; description: string }): Promise<SubSuggest | null> {
  const item = wo.itemCode.trim();
  if (item) {
    const learned = (
      await sql<{ item_key: string; item_name: string; supplier_key: string; supplier_name: string; unit: string; price: number | string; currency: string; order_number: number | string | null; at: string }>`
        select item_key, item_name, supplier_key, supplier_name, unit, price, currency, order_number, updated_at::text as at from purchase_subcontract_items
        where plant_id = ${plantId} and partner_id = ${partner.id} and center_id = ${centerId} and upper(item_key) = upper(${item})
      `
    )[0];
    if (learned && learned.supplier_key)
      return {
        supplierKey: learned.supplier_key,
        supplierName: learned.supplier_name,
        itemKey: learned.item_key,
        itemName: learned.item_name || wo.description,
        unit: learned.unit || "יח",
        basis: unitBasis(learned.unit),
        price: Number(learned.price),
        currency: learned.currency,
        from: `מחיר מאישור קודם${learned.order_number ? ` (הזמנה ${poNumberText(Number(learned.order_number))})` : ""}`,
      };
  }
  const { snapshotLines } = await import("@/modules/purchasing/server/receive.server");
  const snap = await snapshotLines(sql, plantId);
  const accounts = await partnerAccounts(sql, plantId, partner, snap.lines);
  const ours = (key: string, name: string) => accounts.some((a) => sameKey(a.key, key)) || sameSupplier({ supplierName: name, supplierTaxId: "" }, { name: partner.name }) === true;
  if (item) {
    const hit = snap.lines
      .filter((l) => sameKey(l.itemKey, item) && ours(l.accountKey, l.accountName) && l.price > 0)
      .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.number - a.number)[0];
    if (hit)
      return {
        supplierKey: hit.accountKey,
        supplierName: hit.accountName,
        itemKey: hit.itemKey,
        itemName: hit.itemName || wo.description,
        unit: "יח",
        basis: "unit",
        price: hit.price,
        currency: currencyOf(hit.currency),
        from: `רכש אחרון בחשבשבת: הזמנה ${hit.number}${hit.date ? ` (${dayText(hit.date)})` : ""}`,
      };
    const indexed = (await sql<{ last_order: PurchasedItem | string }>`select last_order from material_items where plant_id = ${plantId} and upper(item_key) = upper(${item})`)[0];
    const lo = indexed ? (typeof indexed.last_order === "string" ? (JSON.parse(indexed.last_order) as PurchasedItem) : indexed.last_order) : null;
    if (lo && lo.price > 0 && ours(lo.accountKey, lo.accountName))
      return {
        supplierKey: lo.accountKey,
        supplierName: lo.accountName,
        itemKey: lo.itemKey,
        itemName: lo.itemName || wo.description,
        unit: "יח",
        basis: "unit",
        price: lo.price,
        currency: currencyOf(lo.currency),
        from: `רכש אחרון בחשבשבת: הזמנה ${lo.number}${lo.date ? ` (${dayText(lo.date)})` : ""}`,
      };
  }
  const row = (
    await sql<{ supplier_key: string; supplier_name: string; item_key: string; item_name: string; basis: SubBasis; price: number | string; currency: string }>`
      select supplier_key, supplier_name, item_key, item_name, basis, price, currency from purchase_subcontract_prices
      where plant_id = ${plantId} and partner_id = ${partner.id} and center_id = ${centerId} and active
    `
  )[0];
  if (row && row.supplier_key)
    return {
      supplierKey: row.supplier_key,
      supplierName: row.supplier_name,
      itemKey: row.item_key || item,
      itemName: row.item_name || wo.description,
      unit: BASIS_UNIT[row.basis],
      basis: row.basis,
      price: Number(row.price),
      currency: row.currency,
      from: Number(row.price) > 0 ? "מחירון קבלני משנה" : "מחירון קבלני משנה, בלי מחיר — לבדוק",
    };
  const acc = accounts[0];
  if (acc && item)
    return { supplierKey: acc.key, supplierName: acc.name, itemKey: item, itemName: wo.description, unit: "יח", basis: "unit", price: 0, currency: SHEKEL, from: "אין מחיר קודם — לבדוק" };
  return null;
}

/**
 * הפקע נמצאת עכשיו בשלב פעיל של ספק → שורה בטיוטה. מחזיר מה נעשה (לבדיקות וליומן).
 */
export async function subcontractDraft(sql: Sql, plantId: string, woId: string): Promise<"none" | "mixed" | "exists" | "no-price" | "added"> {
  const step = (
    await sql<{ id: string; center_id: string }>`select s.id, s.center_id from route_steps s join work_orders w on w.id = s.work_order_id where s.work_order_id = ${woId} and w.plant_id = ${plantId} and s.status = 'active' order by s.seq limit 1`
  )[0];
  if (!step) return "none";
  const partnerId = await centerPartner(sql, plantId, step.center_id);
  if (!partnerId) {
    const any = await sql<{ n: number }>`select count(*)::int as n from machines where plant_id = ${plantId} and center_id = ${step.center_id} and active and partner_id <> ''`;
    return any[0]?.n ? "mixed" : "none";
  }
  return (await subcontractLineFor(sql, plantId, { woId, stepId: step.id, centerId: step.center_id, partnerId })).result;
}

/**
 * שורה בטיוטת ההזמנה של הספק לפקע ושלב נתונים — הגוף של subcontractDraft, עם הספק (והכמות) שנמסרים במקום להיגזר מהשלב.
 * ספק חיצוני (P3): בשלב מעורב (אמג'ד / ספק טז / מפעל) הניתוב קובע מי הספק ומה הכמות שלו. פעם אחת לפקע ושלב. הטיוטה אף פעם לא מאושרת כאן.
 */
export async function subcontractLineFor(
  sql: Sql,
  plantId: string,
  o: { woId: string; stepId: string; centerId: string; partnerId: string; qty?: number },
): Promise<{ result: "exists" | "no-price" | "added"; orderId: string; lineId: string }> {
  const { woId, partnerId } = o;
  const step = { id: o.stepId, center_id: o.centerId };
  const done = await sql<{ order_id: string; line_id: string; partner_id: string }>`select order_id, line_id, partner_id from purchase_subcontract_jobs where plant_id = ${plantId} and wo_id = ${woId} and step_id = ${step.id}`;
  if (done.length) {
    const old = done[0]!;
    // אותו ספק (או שורה ישנה בלי ספק רשום): כבר יש שורה. ספק אחר (ניתוב מחדש אחרי שההזמנה של הקודם אושרה, והשורה שלו נשארה): לא משתמשים בשורה שלו —
    // ההזמנה והשורה של הספק הקודם נשארות כמו שהן (משימה למשרד), והרישום שלהן זז הצידה כדי שלספק החדש תיפתח טיוטה משלו
    if (!old.partner_id || old.partner_id === partnerId) return { result: "exists", orderId: old.order_id, lineId: old.line_id };
    await sql`update purchase_subcontract_jobs set step_id = step_id || '~' || ${old.line_id.slice(0, 8)} where plant_id = ${plantId} and wo_id = ${woId} and step_id = ${step.id}`;
  }
  const { readWo } = await import("@/lib/mes/api/workorder");
  const { nowWo } = await import("@/lib/mes/api/qty-now");
  // אחרי השטאנץ הכמות כבר ביחידות גם כשהסימון בגיליונות דלוק (1003536, 1.12.2026: הכמות הוכפלה ביח׳ במבלט)
  const wo = await nowWo(sql, plantId, await readWo(plantId, woId));
  const partner = { id: partnerId, name: (await sql<{ name: string }>`select name from partners where id = ${partnerId} and plant_id = ${plantId}`)[0]?.name ?? "" };
  const s = await suggestFor(sql, plantId, partner, step.center_id, { itemCode: wo.itemCode ?? "", description: wo.description ?? "" });
  if (!s) {
    await addTask(
      sql,
      plantId,
      `purchase-sub-missing-${partnerId}-${step.center_id}`,
      `קבלן משנה בלי ספק בחשבשבת: ${partner.name || "ספק"} · ${centerName(step.center_id)}`,
      `פקע ${wo.woNo} עברה ל${centerName(step.center_id)} (${partner.name || "ספק חיצוני"}). לא נמצא לספק חשבון בחשבשבת (לא ברכש קודם ולא במחירון) — לא נפתחה טיוטה. רכש היום ← מחירון קבלני משנה: מפתח הספק.`,
    );
    return { result: "no-price", orderId: "", lineId: "" };
  }
  const qty = subQty(s.basis, o.qty === undefined ? wo : { ...wo, qty: o.qty });
  const draft = (
    await sql<{ id: string }>`
      select id from purchase_orders where plant_id = ${plantId} and status = 'draft' and auto = 'subcontract' and upper(supplier_key) = upper(${s.supplierKey})
      order by created_at desc limit 1
    `
  )[0];
  let orderId = draft?.id ?? "";
  const noteLine = `פקע ${wo.woNo}: ${s.from}`;
  if (!orderId) {
    orderId = crypto.randomUUID();
    await sql`
      insert into purchase_orders (id, plant_id, supplier_key, supplier_name, created_by, created_by_name, auto, internal_note)
      values (${orderId}, ${plantId}, ${s.supplierKey}, ${s.supplierName || partner.name}, null, 'GOLD FLOW', 'subcontract', ${noteLine.slice(0, 400)})
    `;
    await logOrder(sql, plantId, orderId, SYSTEM, "create", { auto: "subcontract", partner: partner.name });
  } else {
    await sql`
      update purchase_orders set internal_note = left(case when internal_note = '' then ${noteLine} else internal_note || ' · ' || ${noteLine} end, 400), updated_at = now()
      where id = ${orderId} and plant_id = ${plantId}
    `;
  }
  const next = (await sql<{ n: number }>`select coalesce(max(line_no), 0)::int + 1 as n from purchase_lines where order_id = ${orderId} and plant_id = ${plantId}`)[0]!.n;
  const lineId = crypto.randomUUID();
  // הקטלוג (END166): לספק שברשימה עם פעולה פעילה — המק"ט הוא הפעולה (למשל 'הקמה'), והתיאור הוא המוצר והפקע.
  // שם הלקוח שלנו לא נכנס לשורה אף פעם (CTO 29.11: "Never print our end customer's name anywhere on a supplier PO")
  const { operationFor } = await import("@/modules/purchasing/server/operations.server");
  const { operationDetails } = await import("@/modules/purchasing/rules/operations");
  const op = await operationFor(sql, plantId, s.supplierKey, step.center_id);
  const line = op
    ? {
        itemKey: op.code,
        itemName: op.name || s.itemName,
        details: operationDetails({ itemCode: wo.itemCode, description: wo.description, woNo: wo.woNo }),
        price: s.price > 0 ? s.price : op.lastPrice,
        currency: s.price > 0 ? s.currency : op.currency,
      }
    : {
        itemKey: s.itemKey,
        itemName: s.itemName,
        details: [`פקע ${wo.woNo}`, s.itemKey === (wo.itemCode ?? "") ? "" : wo.description].filter(Boolean).join(" · ").slice(0, 200),
        price: s.price,
        currency: s.currency,
      };
  await sql`
    insert into purchase_lines (id, order_id, plant_id, line_no, item_key, item_name, details, qty, unit, price, currency, job_no)
    values (${lineId}, ${orderId}, ${plantId}, ${next}, ${line.itemKey.slice(0, 20)}, ${line.itemName.slice(0, 100)}, ${line.details}, ${qty}, ${s.unit.slice(0, 5)}, ${line.price}, ${line.currency},
      ${wo.woNo.slice(0, 20)})
  `;
  await sql`
    insert into purchase_subcontract_jobs (plant_id, wo_id, step_id, order_id, line_id, partner_id, center_id, wo_no)
    values (${plantId}, ${woId}, ${step.id}, ${orderId}, ${lineId}, ${partnerId}, ${step.center_id}, ${wo.woNo}) on conflict do nothing
  `;
  await logOrder(sql, plantId, orderId, SYSTEM, "subcontract-line", { wo: wo.woNo, center: step.center_id, qty, price: line.price, from: s.from, ...(op ? { op: op.code } : {}) });
  await addTask(
    sql,
    plantId,
    `purchase-sub-${orderId}`,
    `טיוטת הזמנה לקבלן משנה: ${s.supplierName || partner.name || s.supplierKey}`,
    `פקע ${wo.woNo} · ${centerName(step.center_id)} · ${line.itemKey} · ${qtyText(qty)} ${s.unit} · ${s.from}. רכש היום ← הזמנות רכש ב־GOLD FLOW.`,
  );
  return { result: "added", orderId, lineId };
}

/** מצב הזמנות הרכש שמוצגות בסקשן "לספק חיצוני": מספר (אם אושרה), סטטוס, ומצב השידור לחשבשבת */
export async function poStates(sql: Sql, plantId: string, ids: string[]): Promise<Map<string, { orderId: string; number: string; status: string; hashState: string }>> {
  const rows = await sql<{ id: string; number: number | string | null; status: string; hash_state: string }>`
    select id, number, status, hash_state from purchase_orders where plant_id = ${plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
  return new Map(rows.map((r) => [r.id, { orderId: r.id, number: r.number === null ? "" : poNumberText(Number(r.number)), status: r.status, hashState: r.hash_state ?? "" }]));
}

/**
 * ניתוב מחדש / ביטול של יעד אצל ספק: שורת הטיוטה שנפתחה לו יוצאת, כל עוד ההזמנה עדיין טיוטה. הזמנה שאושרה — לא נוגעים: משימה למשרד לבטל אותה.
 * מחזיר מה נעשה. המודול הוא היחיד שיודע על הטבלאות שלו, ולכן זה כאן ולא בליבה.
 */
export async function releaseSubcontractLine(sql: Sql, plantId: string, o: { orderId: string; lineId: string; woNo: string }): Promise<"removed" | "kept"> {
  const order = (await sql<{ status: string; number: number | string | null }>`select status, number from purchase_orders where id = ${o.orderId} and plant_id = ${plantId}`)[0];
  if (!order) return "removed";
  if (order.status !== "draft") {
    await addTask(sql, plantId, `purchase-sub-cancel-${o.lineId}`, "ניתוב שונה אחרי שהזמנת הרכש אושרה", `פקע ${o.woNo} נותבה מחדש / בוטלה, אבל שורה שלה כבר בהזמנה ${order.number === null ? "" : poNumberText(Number(order.number))} שאושרה. לבטל / לעדכן אותה בהזמנה.`);
    return "kept";
  }
  await sql`delete from purchase_lines where id = ${o.lineId} and plant_id = ${plantId} and order_id = ${o.orderId}`;
  await sql`delete from purchase_subcontract_jobs where plant_id = ${plantId} and line_id = ${o.lineId}`;
  await logOrder(sql, plantId, o.orderId, SYSTEM, "subcontract-line-removed", { wo: o.woNo });
  return "removed";
}

/**
 * תיקון ניתוב מהאתר (בעלים 26.11): כמות הורדה מיעד של ספק. טיוטה — השורה יוצאת ("released"), והליבה פותחת אותה מחדש בכמות החדשה
 * (subcontractLineFor, אותו חישוב מחיר ובסיס). הזמנה שאושרה לא משתנה: משימה למשרד, כמו בניתוב מחדש (releaseSubcontractLine). לא שולח לחשבשבת.
 */
export async function subcontractQtyChanged(sql: Sql, plantId: string, o: { orderId: string; lineId: string; woNo: string; oldQty: number; newQty: number; reason: string }): Promise<"released" | "task"> {
  const order = (await sql<{ status: string; number: number | string | null }>`select status, number from purchase_orders where id = ${o.orderId} and plant_id = ${plantId}`)[0];
  if (order && order.status !== "draft") {
    await addTask(sql, plantId, `purchase-sub-qty-${o.lineId}`, "כמות לספק שונתה אחרי שהזמנת הרכש אושרה", `הניתוב תוקן (${o.reason}): ${o.oldQty.toLocaleString("he-IL")} → ${o.newQty.toLocaleString("he-IL")} יח׳ (${o.woNo}), אבל ההזמנה ${order.number === null ? "" : poNumberText(Number(order.number))} כבר אושרה על הכמות הקודמת. לעדכן אותה מול הספק.`);
    return "task";
  }
  await releaseSubcontractLine(sql, plantId, { orderId: o.orderId, lineId: o.lineId, woNo: o.woNo });
  return "released";
}

/**
 * אישור טיוטה של קבלן משנה = המחירון מתמלא בשלבים (בעלים 17.11: "באישור כל עבודה נמלא את המחירון בשלבים"): כל שורה של פקע נשמרת
 * לפי מוצר, ספק ושלב — גם אם המשרד שינה מחיר או מק"ט בטיוטה. שורה במחיר 0 לא נלמדת.
 */
export async function learnFromOrder(sql: Sql, plantId: string, orderId: string, by: string): Promise<number> {
  const o = (await sql<{ auto: string; number: number | string | null; supplier_key: string; supplier_name: string }>`
    select auto, number, supplier_key, supplier_name from purchase_orders where id = ${orderId} and plant_id = ${plantId}
  `)[0];
  if (!o || o.auto !== "subcontract") return 0;
  const jobs = await sql<{ partner_id: string; center_id: string; wo_no: string }>`
    select partner_id, center_id, wo_no from purchase_subcontract_jobs where order_id = ${orderId} and plant_id = ${plantId} and partner_id <> ''
  `;
  const lines = await sql<{ item_key: string; item_name: string; unit: string; price: number | string; currency: string; job_no: string | null }>`
    select item_key, item_name, unit, price, currency, job_no from purchase_lines where order_id = ${orderId} and plant_id = ${plantId}
  `;
  // שורה של פעולה מהקטלוג (END166): נלמדת לפי המוצר של הפקע, כדי שהעבודה הבאה של אותו מוצר תמצא את המחיר (והפעולה תחליף שוב את המק"ט)
  const opCodes = new Set(
    (await sql<{ code: string }>`select code from purchase_operations where plant_id = ${plantId}`).map((r) => r.code.trim().toUpperCase()),
  );
  const products = new Map(
    (
      await sql<{ wo_no: string; item_code: string | null }>`
        select w.wo_no, o.item_code from work_orders w join orders o on o.id = w.order_id
        where w.plant_id = ${plantId} and w.wo_no in (select jsonb_array_elements_text(${JSON.stringify(jobs.map((j) => j.wo_no))}::jsonb))
      `
    ).map((r) => [r.wo_no, (r.item_code ?? "").trim()]),
  );
  let n = 0;
  for (const l of lines) {
    const j = jobs.find((x) => x.wo_no && x.wo_no === (l.job_no ?? ""));
    if (!j || !l.item_key || !(Number(l.price) > 0)) continue;
    const isOp = opCodes.has(l.item_key.trim().toUpperCase());
    const key = isOp ? products.get(j.wo_no) || "" : l.item_key;
    if (!key) continue;
    await sql`
      insert into purchase_subcontract_items (plant_id, partner_id, center_id, item_key, item_name, supplier_key, supplier_name, unit, price, currency, order_number, updated_by_name)
      values (${plantId}, ${j.partner_id}, ${j.center_id}, ${key}, ${l.item_name}, ${o.supplier_key}, ${o.supplier_name}, ${l.unit}, ${Number(l.price)}, ${l.currency},
        ${o.number === null ? null : Number(o.number)}, ${by})
      on conflict (plant_id, partner_id, center_id, item_key) do update set item_name = excluded.item_name, supplier_key = excluded.supplier_key,
        supplier_name = excluded.supplier_name, unit = excluded.unit, price = excluded.price, currency = excluded.currency, order_number = excluded.order_number,
        updated_by_name = excluded.updated_by_name, updated_at = now()
    `;
    n++;
  }
  return n;
}

/** המחירים לפי מוצר שנלמדו (למסך המחירון) */
export async function learnedItems(sql: Sql, plantId: string) {
  const rows = await sql<{
    partner_id: string;
    partner_name: string | null;
    center_id: string;
    item_key: string;
    item_name: string;
    supplier_key: string;
    unit: string;
    price: number | string;
    currency: string;
    order_number: number | string | null;
    updated_by_name: string;
    updated_at: string;
  }>`
    select i.partner_id, pa.name as partner_name, i.center_id, i.item_key, i.item_name, i.supplier_key, i.unit, i.price, i.currency, i.order_number, i.updated_by_name,
      i.updated_at::text as updated_at
    from purchase_subcontract_items i left join partners pa on pa.id = i.partner_id and pa.plant_id = i.plant_id
    where i.plant_id = ${plantId} order by i.updated_at desc limit 300
  `;
  return rows.map((r) => ({
    partnerId: r.partner_id,
    partnerName: r.partner_name ?? "",
    centerId: r.center_id,
    centerName: centerName(r.center_id),
    itemKey: r.item_key,
    itemName: r.item_name,
    supplierKey: r.supplier_key,
    unit: r.unit,
    price: Number(r.price),
    currency: r.currency,
    orderNumber: r.order_number === null ? "" : poNumberText(Number(r.order_number)),
    by: r.updated_by_name,
    at: r.updated_at,
  }));
}

export async function forgetItem(sql: Sql, plantId: string, x: { partnerId: string; centerId: string; itemKey: string }): Promise<void> {
  await sql`delete from purchase_subcontract_items where plant_id = ${plantId} and partner_id = ${x.partnerId} and center_id = ${x.centerId} and item_key = ${x.itemKey}`;
}

/**
 * בטיוטה של קבלן משנה: שורות בלי מחיר מקבלות את הרכש האחרון של המוצר בחשבשבת — שאלה לסוכן לפי מק"ט, בלי הגבלת זמן
 * (כמו בזיהוי פריט בבקשת חומר). רק כשהרכש האחרון היה מאותו ספק. ask — השאלה לסוכן (בבדיקות: מזויפת).
 */
export async function refreshFromHash(
  sql: Sql,
  plantId: string,
  orderId: string,
  ask: (itemKey: string) => Promise<PurchasedItem[]>,
): Promise<{ updated: number; asked: number }> {
  const o = (await sql<{ status: string; auto: string; supplier_key: string; supplier_name: string }>`
    select status, auto, supplier_key, supplier_name from purchase_orders where id = ${orderId} and plant_id = ${plantId}
  `)[0];
  if (!o) throw new MesError("ההזמנה לא נמצאה");
  if (o.status !== "draft") throw new MesError("רק בטיוטה");
  const lines = await sql<{ id: string; item_key: string; job_no: string | null }>`
    select id, item_key, job_no from purchase_lines where order_id = ${orderId} and plant_id = ${plantId} and price = 0 and item_key <> ''
  `;
  let updated = 0;
  for (const l of lines) {
    const got = (await ask(l.item_key)).find((x) => sameKey(x.itemKey, l.item_key));
    if (!got || !(got.price > 0)) continue;
    if (!sameKey(got.accountKey, o.supplier_key) && sameSupplier({ supplierName: got.accountName, supplierTaxId: "" }, { name: o.supplier_name }) !== true) continue;
    await sql`
      update purchase_lines set price = ${got.price}, currency = ${currencyOf(got.currency)}, item_name = case when item_name = '' then ${got.itemName} else item_name end,
        last_price = ${got.price}, last_currency = ${currencyOf(got.currency)}, last_number = ${got.number}, last_date = ${got.date}::date
      where id = ${l.id} and plant_id = ${plantId}
    `;
    await logOrder(sql, plantId, orderId, SYSTEM, "subcontract-price", { item: l.item_key, price: got.price, number: got.number });
    updated++;
  }
  if (updated) await sql`update purchase_orders set updated_at = now() where id = ${orderId} and plant_id = ${plantId}`;
  return { updated, asked: lines.length };
}

// ───────── המחירון (בעלים ואדמיניסטרציה) ─────────

export async function listSubPrices(sql: Sql, plantId: string): Promise<{ rows: SubPrice[]; partners: { id: string; name: string }[]; centers: { id: string; name: string; partners: string[] }[] }> {
  const rows = await sql<{
    id: string;
    partner_id: string;
    partner_name: string | null;
    center_id: string;
    supplier_key: string;
    supplier_name: string;
    item_key: string;
    item_name: string;
    basis: SubBasis;
    price: number | string;
    currency: string;
    active: boolean;
    updated_by_name: string;
    updated_at: string;
  }>`
    select p.id, p.partner_id, pa.name as partner_name, p.center_id, p.supplier_key, p.supplier_name, p.item_key, p.item_name, p.basis, p.price, p.currency, p.active,
      p.updated_by_name, p.updated_at::text as updated_at
    from purchase_subcontract_prices p left join partners pa on pa.id = p.partner_id and pa.plant_id = p.plant_id
    where p.plant_id = ${plantId} order by pa.name, p.center_id
  `;
  const partners = await sql<{ id: string; name: string }>`select id, name from partners where plant_id = ${plantId} and role in ('supplier', 'both') order by name`;
  const machines = await sql<{ center_id: string; partner_id: string }>`select distinct center_id, partner_id from machines where plant_id = ${plantId} and active and partner_id <> ''`;
  const centers = new Map<string, Set<string>>();
  for (const m of machines) centers.set(m.center_id, (centers.get(m.center_id) ?? new Set()).add(m.partner_id));
  return {
    rows: rows.map((r) => ({
      id: r.id,
      partnerId: r.partner_id,
      partnerName: r.partner_name ?? "",
      centerId: r.center_id,
      centerName: centerName(r.center_id),
      supplierKey: r.supplier_key,
      supplierName: r.supplier_name,
      itemKey: r.item_key,
      itemName: r.item_name,
      basis: r.basis,
      price: Number(r.price),
      currency: r.currency,
      active: r.active,
      updatedBy: r.updated_by_name,
      updatedAt: r.updated_at,
    })),
    partners,
    centers: [...centers.entries()].map(([id, set]) => ({ id, name: centerName(id), partners: [...set] })),
  };
}

export type SubPriceInput = Pick<SubPrice, "partnerId" | "centerId" | "supplierKey" | "supplierName" | "itemKey" | "itemName" | "basis" | "price" | "currency" | "active">;

export function checkSubPrice(x: SubPriceInput): string[] {
  const stop: string[] = [];
  if (!x.partnerId) stop.push("בחרו ספק חיצוני");
  if (!x.centerId) stop.push("בחרו שלב");
  if (!x.supplierKey.trim()) stop.push("חסר מפתח הספק בחשבשבת");
  else if (x.supplierKey.trim().length > 15) stop.push("מפתח הספק ארוך מ־15 תווים");
  if (!x.itemKey.trim()) stop.push('חסר מק"ט השירות בחשבשבת');
  else if (x.itemKey.trim().length > 20) stop.push('מק"ט ארוך מ־20 תווים');
  if (!(x.price >= 0) || x.price > 999_999.999) stop.push("מחיר לא תקין");
  if (!(CURRENCIES as readonly string[]).includes(x.currency)) stop.push("מטבע לא מוכר");
  if (!BASIS_HE[x.basis]) stop.push("בסיס מחיר לא מוכר");
  return stop;
}

export async function saveSubPrice(sql: Sql, plantId: string, by: string, x: SubPriceInput): Promise<void> {
  const stop = checkSubPrice(x);
  if (stop.length) throw new MesError(stop.join(" · "));
  const partner = await sql`select 1 from partners where id = ${x.partnerId} and plant_id = ${plantId} and role in ('supplier', 'both')`;
  if (!partner.length) throw new MesError("הספק החיצוני לא נמצא");
  await sql`
    insert into purchase_subcontract_prices (id, plant_id, partner_id, center_id, supplier_key, supplier_name, item_key, item_name, basis, price, currency, active, updated_by_name)
    values (${crypto.randomUUID()}, ${plantId}, ${x.partnerId}, ${x.centerId}, ${x.supplierKey.trim()}, ${x.supplierName.trim()}, ${x.itemKey.trim()}, ${x.itemName.trim()}, ${x.basis},
      ${x.price}, ${x.currency}, ${x.active}, ${by})
    on conflict (plant_id, partner_id, center_id) do update set supplier_key = excluded.supplier_key, supplier_name = excluded.supplier_name, item_key = excluded.item_key,
      item_name = excluded.item_name, basis = excluded.basis, price = excluded.price, currency = excluded.currency, active = excluded.active,
      updated_by_name = excluded.updated_by_name, updated_at = now()
  `;
}

export async function deleteSubPrice(sql: Sql, plantId: string, id: string): Promise<void> {
  await sql`delete from purchase_subcontract_prices where id = ${id} and plant_id = ${plantId}`;
}
