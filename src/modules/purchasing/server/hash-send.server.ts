/**
 * מודול הרכש: שידור הזמנת רכש לחשבשבת דרך הסוכן (בעלים 20.11.2026: "כן, לבנות" — על "קליטה אוטומטית של הזמנת רכש דרך הסוכן").
 *
 * עד היום "קובץ לחשבשבת" הוריד IMOVEIN (קוד 34) ואיש ה־IT לשעבר קלט ביד. מעכשיו, כשהמתג של הבעלים דולק (purchase_settings.hash_auto, כבוי מהמיגרציה):
 *   1. הזמנה שאושרה נכנסת לתור (queued), ו־wantHashSync מעיר את הסוכן בשרת חשבשבת. הזמנה מאושרת מלפני המתג — "שידור לחשבשבת" בהזמנה.
 *   2. hash-sync.ps1 שואל pending (הליבה מחזירה גם orders דרך השקע src/lib/mes/purchase-hash-hook.ts), ובודק בחשבשבת — קריאה בלבד:
 *      הזמנה שכבר יש לה מסמך מופק במספר שלנו אצל אותו ספק (נקלטה ביד) — מדווחת ולא נשלחת שוב; ספק או פריט שאין בחשבשבת.
 *   3. po-files (buildOrderFiles): הקובץ — אותו מבנה שנקלט בחברה האמיתית ב־15.11 (26900021 שמרה את המספר שלנו). PRM אחד לקובץ,
 *      ולכן הזמנות בריצה נפרדת מתעודות המשלוח (התעודות קודם). הזמנה שלא תיכנס (ספק / פריט חסר, אין שער, אין תאריך אספקה) — "נכשלה"
 *      עם הסיבה, ומשימה לאדמיניסטרציה. מה שנשלח — sent.
 *   4. הסוכן כותב לתיקיית הקליטה (C:\hash\rep\goldflow), המחשב של איש ה־IT לשעבר קולט (Masofon2, הקליטה הקבועה — מסמך אמיתי), והסוכן קורא בחשבשבת
 *      מה נוצר: po-report (applyOrderReport) — השורות עוברות ב־verifyOrders: "נמצאה וזהה" / "פער", והבקשות של התחנות מתקשרות לשורות.
 * לא כותבים ל־SQL של חשבשבת אף פעם — רק קבצי ממשק. במצב dry (hash_sync.mode) — קבצים לתת־תיקייה dry, בלי סימון.
 */
import { incident } from "@/lib/incidents/hook";
import { failureWhy, masofonError } from "@/modules/purchasing/rules/masofon-err";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError } from "@/lib/mes/api/core";
import { buildHashAccounts, buildHashItems } from "@/lib/mes/hash-cards";
import { encode1255 } from "@/lib/mes/hashavshevet";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { israelYmd } from "@/lib/mes/rules/dates";
import { addWorkdays } from "@/lib/mes/rules/tasks";
import { shapeHashAnswer, type HashAnswers } from "@/lib/mes/rules/hash-query";
import { fileDetails, poNumberText } from "@/modules/purchasing/rules/order";
import { BOI_CODE, buildPoFile, checkPoFile, SHEKEL, type PoFileOrder } from "@/modules/purchasing/rules/po-file";
import { rateSource } from "@/modules/purchasing/rules/rate-source";
import { verifyOrders } from "@/modules/purchasing/server/apply.server";
import { hashBusy, inHash, loadOrder, logOrder, type OrderView } from "@/modules/purchasing/server/orders.server";

/** הזמנות בכל ריצה — השאר בריצה הבאה */
const MAX_ORDERS = 20;
const BY = { id: null, name: "חשבשבת אוטומטי" } as const;

/** המתג של הבעלים */
export async function hashAutoOn(sql: Sql, plantId: string): Promise<boolean> {
  return Boolean((await sql<{ on: boolean }>`select hash_auto as on from purchase_settings where plant_id = ${plantId}`)[0]?.on);
}

/** לתור. רק הזמנה מאושרת עם מספר, שעוד לא בחשבשבת ולא בדרך. true — נכנסה */
export async function queueOrder(sql: Sql, plantId: string, id: string, who: { id: string | null; name: string }, why: "approve" | "manual"): Promise<boolean> {
  const done = await sql<{ id: string }>`
    update purchase_orders set hash_state = 'queued', hash_error = '', hash_queued_at = now(), hash_batch = ''
    where id = ${id} and plant_id = ${plantId} and status = 'approved' and number is not null and hash_state in ('', 'file', 'failed')
    returning id
  `;
  if (!done.length) return false;
  await logOrder(sql, plantId, id, who, "hash-queued", { why });
  return true;
}

/** "שידור לחשבשבת" בהזמנה (בעלים / אדמיניסטרציה): הזמנה מאושרת מלפני המתג, או אחרי שנכשלה ותוקנה */
export async function queueByHand(sql: Sql, member: Member, id: string): Promise<void> {
  if (!(await hashAutoOn(sql, member.plantId))) throw new MesError('השידור לחשבשבת כבוי — הבעלים מדליק אותו ב"רכש היום" ← הגדרות');
  const o = await loadOrder(sql, member.plantId, id);
  if (o.status !== "approved" || !o.number) throw new MesError("שידור לחשבשבת — רק להזמנה מאושרת");
  if (inHash(o.hashState)) throw new MesError("ההזמנה כבר נמצאה בחשבשבת");
  if (hashBusy(o.hashState)) throw new MesError("ההזמנה כבר בשידור לחשבשבת");
  if (!(await queueOrder(sql, member.plantId, id, { id: member.userId, name: member.displayName }, "manual"))) throw new MesError("ההזמנה השתנתה בינתיים — טענו מחדש");
}


/** שער בנק ישראל ליום ההזמנה (או היום האחרון שפורסם לפניו) לכל מטבע חוץ. בלי תשובה — בלי שער, והקובץ נעצר עם הסיבה */
export async function poRates(currencies: string[], date: string): Promise<Record<string, number>> {
  if (!currencies.length) return {};
  const forced = rateSource();
  if (forced) return forced(currencies, date);
  const { boiRateUrl, parseBoiRates, rateOn } = await import("@/lib/mes/rules/boi-rate");
  const { addDaysYmd } = await import("@/lib/mes/rules/dates");
  const out: Record<string, number> = {};
  for (const c of currencies) {
    const code = BOI_CODE[c];
    if (!code) continue;
    try {
      const res = await fetch(boiRateUrl(code, addDaysYmd(date, -14), date), { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const r = rateOn(parseBoiRates(await res.text()), date);
        if (r) out[c] = r.rate;
      }
    } catch {
      // בלי שער — checkPoFile עוצר
    }
  }
  return out;
}

export const foreignOf = (o: OrderView) => [...new Set(o.lines.map((l) => l.currency).filter((c) => c !== SHEKEL))];

/** ההזמנה כמו שהיא נכנסת לקובץ — אותו דבר ביד ("קובץ לחשבשבת") ובשידור */
export function poFileInput(o: OrderView, rates: Record<string, number>): PoFileOrder {
  return {
    supplierKey: o.head.supplierKey,
    number: o.number ?? 0,
    docDate: o.docDate ?? "",
    details: fileDetails(o.head.note, o.number ? poNumberText(o.number) : "", o.head.urgency),
    due: o.head.due,
    lines: o.lines.map((l) => ({ itemKey: l.itemKey, itemName: l.itemName, qty: l.qty, price: l.price, currency: l.currency, unit: l.unit, due: l.due })),
    rates,
  };
}

/**
 * בשידור דרך הסוכן — שורות במטבע חוץ עוברות לשקלים לפי שער בנק ישראל ליום ההזמנה (בעלים 22.11: "להמיר לשקלים").
 * הקליטה האוטומטית (Masofon2, -6) דוחה הזמנת רכש עם שורה במטבע חוץ: "Stock100 מטבע המסמך חייב להיות זהה למטבע המוביל בחברה"
 * (יומן 22.11 12:42, 26/R00001 באירו), אף שהכותרת בש"ח. הקובץ ביד נשאר במטבע המקורי — חלון הקליטה מקבל אותו.
 */
export const shekelPrice = (price: number, rate: number) => Math.round(price * rate * 1000) / 1000;
export function inShekels(input: PoFileOrder): PoFileOrder {
  return {
    ...input,
    lines: input.lines.map((l) => (l.currency === SHEKEL ? l : { ...l, price: shekelPrice(l.price, input.rates[l.currency] ?? 0), currency: SHEKEL })),
    rates: {},
    noRate: true,
  };
}

export type PendingPurchaseOrder = {
  id: string;
  number: number;
  numberText: string;
  supplierKey: string;
  supplier: string;
  date: string;
  /** מפתחות הפריטים — הסוכן בודק שיש להם כרטיס בחשבשבת */
  items: string[];
};

/** הזמנות בתור, הוותיקות קודם */
export async function pendingOrders(sql: Sql, plantId: string): Promise<PendingPurchaseOrder[]> {
  const rows = await sql<{ id: string; number: number | string; supplier_key: string; supplier_name: string; doc_date: string | null; items: string[] | null }>`
    select o.id, o.number, o.supplier_key, o.supplier_name, o.doc_date::text as doc_date,
           (select array_agg(distinct l.item_key) from purchase_lines l where l.order_id = o.id and l.item_key <> '') as items
    from purchase_orders o
    where o.plant_id = ${plantId} and o.hash_state = 'queued' and o.status = 'approved' and o.number is not null
    order by o.hash_queued_at, o.number
    limit ${MAX_ORDERS}
  `;
  return rows.map((r) => ({
    id: r.id,
    number: Number(r.number),
    numberText: poNumberText(Number(r.number)),
    supplierKey: r.supplier_key,
    supplier: r.supplier_name,
    date: (r.doc_date ?? "").slice(0, 10),
    items: (r.items ?? []).filter(Boolean),
  }));
}

export type OrderFilesInput = {
  ids?: string[];
  /** מפתחות פריטים שאין להם כרטיס בחשבשבת */
  missingItems?: string[];
  /** מפתחות ספקים שאין בחשבשבת */
  missingAccounts?: string[];
};

const b64 = (text: string) => Buffer.from(encode1255(text)).toString("base64");
const lower = (s: string) => s.trim().toLowerCase();

async function failTask(sql: Sql, plantId: string, o: OrderView, why: string) {
  try {
    const due = addWorkdays(israelYmd(), 0, isBusinessDay);
    const number = o.number ? poNumberText(o.number) : "";
    await sql`
      insert into tasks (id, plant_id, title, description, admin_note, status, priority, assignee_role, start_date, due_date, created_by, created_by_name)
      values (${`purchase-hash-${o.id}`}, ${plantId}, ${`הזמנת רכש ${number} לא נקלטה בחשבשבת`.slice(0, 200)},
        ${[`ספק: ${o.head.supplierName} (${o.head.supplierKey})`, `הסיבה: ${why}`, 'מתקנים בהזמנה ב־GOLD FLOW (שמירה = אישור מחדש), או ב"שידור לחשבשבת" אחרי שהבעיה תוקנה בחשבשבת.'].join("\n")},
        '', 'todo', 'high', 'admin', ${due}::date, ${due}::date, '', ${BY.name})
      on conflict (id) do update set status = 'todo', description = excluded.description
    `;
  } catch (e) {
    console.error("[purchase-hash-task]", e instanceof Error ? e.message : e);
  }
}

async function markFailed(sql: Sql, plantId: string, o: OrderView, why: string, detail: Record<string, unknown> = {}) {
  const text = why.slice(0, 900);
  const done = await sql<{ id: string }>`
    update purchase_orders set hash_state = 'failed', hash_error = ${text} where id = ${o.id} and plant_id = ${plantId} and hash_state in ('queued', 'sent') returning id
  `;
  if (!done.length) return;
  await logOrder(sql, plantId, o.id, BY, "hash-failed", { why: text, ...detail });
  await failTask(sql, plantId, o, text);
  await incident({ plantId, area: "hash", kind: "export-po", severity: "high", key: "hash:export-po", message: `הזמנת רכש לא נקלטה בחשבשבת: ${text}`, detail, fixHint: "מסך ההזמנה: תקנו את הסיבה ושלחו שוב לחשבשבת" }, { sql });
}

/** po-files: הקבצים להזמנות בתור (בלי אלה שהסוכן מצא כבר בחשבשבת — הן מדווחות ישר) */
export async function buildOrderFiles(plantId: string, mode: string, input: OrderFilesInput) {
  const wanted = (input.ids ?? []).map(String);
  const pick = (list: PendingPurchaseOrder[]) => (wanted.length ? list.filter((o) => wanted.includes(o.id)) : list);
  // השערים לפני הטרנזקציה: לא מחזיקים את המסד בזמן שמחכים לבנק ישראל
  const pre = await getSql();
  const rates = new Map<string, Record<string, number>>();
  for (const p of pick(await pendingOrders(pre, plantId))) {
    const o = await loadOrder(pre, plantId, p.id);
    rates.set(o.id, await poRates(foreignOf(o), o.docDate ?? israelYmd()));
  }
  const missingItems = new Set((input.missingItems ?? []).map((k) => lower(String(k))));
  const missingAccounts = new Set((input.missingAccounts ?? []).map((k) => lower(String(k))));
  const live = mode === "live";
  return withTransaction(async (sql) => {
    const batch = `po-${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "")}`;
    const ok: { o: OrderView; doc: string; prm: string; rates: Record<string, number> }[] = [];
    const failed: { id: string; number: string; why: string }[] = [];
    for (const p of pick(await pendingOrders(sql, plantId))) {
      const o = await loadOrder(sql, plantId, p.id);
      const stop: string[] = [];
      if (missingAccounts.has(lower(o.head.supplierKey))) stop.push(`הספק ${o.head.supplierKey} לא קיים בחשבשבת`);
      for (const k of [...new Set(o.lines.map((l) => l.itemKey.trim()).filter((k) => missingItems.has(lower(k))))]) {
        stop.push(`פריט ${k} לא קיים בחשבשבת — לפתוח לו כרטיס שם, או לבחור פריט קיים`);
      }
      const orderRates = rates.get(o.id) ?? {};
      const original = poFileInput(o, orderRates);
      stop.push(...checkPoFile(original));
      const fileInput = inShekels(original);
      if (!stop.length && ok.length) {
        // PRM אחד לקובץ: הזמנה שהמבנה שלה שונה (לא אמור לקרות בקוד 34) — בריצה הבאה
        if (buildPoFile(fileInput).prm !== ok[0]!.prm) continue;
      }
      if (stop.length) {
        failed.push({ id: o.id, number: o.number ? poNumberText(o.number) : "", why: stop.join(" · ") });
        if (live) await markFailed(sql, plantId, o, stop.join(" · "));
        continue;
      }
      const file = buildPoFile(fileInput);
      ok.push({ o, doc: file.doc, prm: file.prm, rates: orderRates });
    }
    if (live && ok.length) {
      await sql`
        update purchase_orders set hash_state = 'sent', hash_batch = ${batch}, hash_sent_at = now(), hash_error = ''
        where plant_id = ${plantId} and hash_state = 'queued' and id in (select jsonb_array_elements_text(${JSON.stringify(ok.map((x) => x.o.id))}::jsonb))
      `;
      // השער נשמר ביומן: הבדיקה אחרי הקליטה משווה את המחיר בשקלים שנשלח
      for (const { o, rates: r } of ok) await logOrder(sql, plantId, o.id, BY, "hash-sent", { batch, lines: o.lines.length, rates: r });
    }
    const heshin = buildHashAccounts([]);
    const itemin = buildHashItems([]);
    return {
      mode,
      batch,
      orders: ok.map(({ o }) => ({ id: o.id, number: o.number, numberText: o.number ? poNumberText(o.number) : "", supplierKey: o.head.supplierKey })),
      failed,
      files: {
        heshin: { dat: b64(heshin.dat), prm: heshin.prm },
        itemin: { dat: b64(itemin.dat), prm: itemin.prm },
        imovein: { doc: b64(ok.map((x) => x.doc).join("")), prm: ok[0]?.prm ?? "" },
      },
    };
  });
}

export type OrderReportResult = {
  id: string;
  stockId?: number;
  documentId?: number;
  lines?: unknown[];
  error?: string;
  before?: boolean;
  /** הטקסט של יומן השגיאות של Masofon2 (הקובץ החדש ביותר אחרי הקליטה), כמו שהסוכן קרא אותו */
  errLog?: string;
};

/**
 * po-report: מה נוצר בחשבשבת. נמצא מסמך — השורות שלו עוברות ב־verifyOrders ("נמצאה וזהה" / "פער", והבקשות מתקשרות);
 * לא נמצא — "נכשלה" עם הסיבה ומשימה. before = הסוכן מצא את המסמך עוד לפני השידור (נקלטה ביד) — לא נשלחה שוב.
 */
export async function applyOrderReport(plantId: string, mode: string, input: { batch?: string; results?: OrderReportResult[] }) {
  let imported = 0;
  let failed = 0;
  if (mode !== "live") return { imported, failed, mode };
  const batch = String(input.batch ?? "").slice(0, 60);
  for (const r of (input.results ?? []).slice(0, 100)) {
    const id = String(r.id ?? "");
    if (!id) continue;
    await withTransaction(async (sql) => {
      const row = (await sql<{ hash_state: string }>`select hash_state from purchase_orders where id = ${id} and plant_id = ${plantId} for update`)[0];
      if (!row || !["queued", "sent"].includes(row.hash_state)) return;
      const o = await loadOrder(sql, plantId, id);
      const stockId = Math.trunc(Number(r.stockId) || 0);
      if (stockId > 0) {
        imported++;
        await sql`update purchase_orders set hash_doc_id = ${stockId}, hash_error = '', hash_checked_at = now() where id = ${id} and plant_id = ${plantId}`;
        await logOrder(sql, plantId, id, BY, "hash-imported", { stock: stockId, document: Math.trunc(Number(r.documentId) || 0), batch, before: Boolean(r.before) });
        const { lines } = shapeHashAnswer({ kind: "purchasing", from: "2000-01-01" }, { lines: r.lines ?? [] }, israelYmd()) as HashAnswers["purchasing"];
        // השורות של המסמך הזה בלבד; בלי שורות (סוכן שלא שלח) — הקריאה התקופתית תמצא אותה
        const mine = lines.filter((l) => l.docId === stockId);
        if (mine.length) await verifyOrders(sql, plantId, mine);
        else await sql`update purchase_orders set hash_state = 'sent' where id = ${id} and plant_id = ${plantId}`;
        await sql`update tasks set status = 'done' where id = ${`purchase-hash-${id}`} and plant_id = ${plantId} and status <> 'done'`;
      } else {
        const err = masofonError(r.errLog);
        if (err.duplicate) {
          // חשבשבת דחתה כי המסמך כבר קיים (פסילת כפילות): לא כשל. נשארת "נשלחה", והקריאה התקופתית מוצאת ומאמתת
          await sql`update purchase_orders set hash_state = 'sent', hash_error = '' where id = ${id} and plant_id = ${plantId}`;
          await logOrder(sql, plantId, id, BY, "hash-duplicate", { batch, masofon: err.text });
          await sql`update tasks set status = 'done' where id = ${`purchase-hash-${id}`} and plant_id = ${plantId} and status <> 'done'`;
          return;
        }
        failed++;
        await markFailed(sql, plantId, o, failureWhy(String(r.error ?? "לא נמצאה בחשבשבת אחרי הקליטה"), r.errLog), { batch, masofon: err.text });
      }
    });
  }
  return { imported, failed, mode, batch };
}
