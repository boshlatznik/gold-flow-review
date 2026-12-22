/**
 * תעודות משלוח לחשבשבת (בעלים 29.10.2026: "כל תעודה שהוצאה ב gold flow תיראה בחשבשבת", "עם מחיר לחשבשבת").
 *
 * • listHashExport: התעודות שהונפקו ועוד לא נשלחו לחשבשבת (ממתינות), עם מה שיפריע לקליטה — בלי מספר לקוח בכרטיס
 *   (בחשבשבת אין חשבון בשם הלקוח), שורה בלי מחיר; ומה שכבר נשלח, לפי אצווה.
 * • exportHash: קובץ אחד (IMOVEIN.DOC + IMOVEIN.PRM) לכל התעודות שנבחרו — נבנה מחדש מהנתונים (hashLinesFor: מסמך 21, מחיר
 *   ההזמנה, תאריך כל תעודה) — והתעודות מסומנות "נשלחה לחשבשבת" באצווה אחת. תעודה שכבר נשלחה לא נכנסת שוב.
 * • downloadHashBatch: אותו קובץ של אצווה שכבר נשלחה (הקובץ אבד / הקליטה נכשלה ומנסים שוב), בלי לשנות סימונים.
 * • markHashSent: "כבר בחשבשבת" (תעודה שהוקלדה שם ביד, בלי קובץ) או החזרה לממתינות. מה שנקלט לא חוזר: הוא היה נשלח שוב, עם המבלט שעליו.
 *
 * קליטה בחשבשבת: כללי ← ממשקים - יבוא נתוני מלאי ← יבוא תנועות מלאי ← "יבוא מקובץ טקסט", מתיקיית הקלט שבהגדרות הממשקים
 * (במפעל: \\MAIN_SERVER\hash\rep). מסמך 21 = תעודת משלוח סוכן בטבלת הקודים של הממשק, והמספר נשאר של GOLD FLOW. לא "יבוא למאגר זמני" (בעלים 2.11).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { buildHashMove, PriceDoesNotFit, type HashLine } from "@/lib/mes/hashavshevet";
import { heNum, parseSpec } from "@/lib/mes/catalog";
import { auxOnNotes } from "./aux-items";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { MesError, obj, requireMember, requireRole, settle, str } from "./core";
import type { Result } from "./core";
import { hashLinesFor } from "./delivery";
import { lastHashSettingChange, logHashSetting, type HashSettingChange } from "@/lib/mes/hash-audit.server";
import { mergeLastReport } from "@/lib/mes/hash-sync.server";
import { markSentAtZero } from "@/lib/mes/order-price-alert.server";
import { prepareNote } from "@/lib/mes/rules/hash-fit";
import { isNoItemCode } from "@/lib/mes/rules/hash-limits";
import { logDeliveryEvent } from "./delivery-desk";
import { wantHashSync } from "@/lib/mes/hash-sync-flag";
import { guardNote, guardText } from "@/lib/mes/rules/hash-guard";
import { splitGuardText } from "@/lib/mes/rules/hash-zero-price";
import { hashGateBlock } from "@/lib/mes/rules/logix-partial";
import { resendInput } from "@/lib/mes/rules/hash-resend";
import type { HashCheck, HashDiag, HashRun } from "@/lib/mes/rules/hash-diag";

export type HashRow = {
  id: string;
  docNo: string;
  docDate: string;
  customer: string;
  /** מספר הלקוח בכרטיס = מפתח החשבון בחשבשבת; ריק — לא ייקלט */
  customerKey: string;
  lines: number;
  /** סכום לפני מע״מ: כמות × מחיר ההזמנה */
  value: number;
  problems: string[];
  /** חומר עזר שנשלח באותו מסמך, ולא מופיע בתעודה המודפסת */
  aux: string[];
  sentAt: string;
  sentBy: string;
  batch: string;
  /** קליטה אוטומטית: '' · sent · imported · failed */
  hashStatus: string;
  /** מזהה המסמך בחשבשבת וסוגו (4 תעודת משלוח, 10 ת.מ. סוכן) */
  hashDocId: number | null;
  hashDocType: number | null;
  hashError: string;
  /** note — תעודה; charge — חיוב חומר עזר בלי תעודה */
  kind: string;
  /** מה הבדיקה לפני השליחה מצאה */
  guard: string;
  /** הבדיקה אחרי הקליטה: '' לא נבדק · ok תקין · אחרת ההבדלים */
  check: string;
};

export type HashExportView = { pending: HashRow[]; sent: HashRow[] };
export type HashFile = { doc: string; prm: string; count: number; batch: string; skipped: { docNo: string; why: string }[]; warnings: string[] };

const SENDABLE = ["issued", "shipped"];
/** תעודת לקוח חו״ל: השער נקרא מבנק ישראל ברגע השליחה, אז היא נשלחת רק בקליטה האוטומטית (hash-sync) */
const FOREIGN_NOTE = "תעודת חו״ל (מסמך 135): נשלחת בקליטה האוטומטית בלבד, בשער של בנק ישראל";

async function rowsOf(sql: Sql, plantId: string, where: "pending" | "sent"): Promise<HashRow[]> {
  type Doc = { kind: string; id: string; doc_no: string; doc_date: string; customer: string; hash_sent_at: string | null; hash_sent_by: string; hash_batch: string; hash_status: string; hash_doc_id: number | null; hash_doc_type: number | null; hash_error: string; hash_guard: string; hash_check: string };
  const docs =
    where === "pending"
      ? await sql<Doc>`
          select id, doc_no, doc_date::text as doc_date, customer, hash_sent_at::text as hash_sent_at, hash_sent_by, hash_batch,
            hash_status, hash_doc_id, hash_doc_type, hash_error, hash_guard, hash_check, kind
          from deliveries
          where deliveries.plant_id = ${plantId} and status in ('issued', 'shipped') and hash_sent_at is null
            and (kind = 'note' or exists (select 1 from orders o where o.aux_delivery_id = deliveries.id and o.plant_id = ${plantId}))
          order by doc_date, doc_no
          limit 1000
        `
      : await sql<Doc>`
          select id, doc_no, doc_date::text as doc_date, customer, hash_sent_at::text as hash_sent_at, hash_sent_by, hash_batch,
            hash_status, hash_doc_id, hash_doc_type, hash_error, hash_guard, hash_check, kind
          from deliveries
          where plant_id = ${plantId} and status in ('issued', 'shipped') and hash_sent_at is not null
          order by hash_sent_at desc, doc_no
          limit 300
        `;
  // נשארים ברשימה גם אחרי 300 האחרונים: חיוב חומר עזר, כי רק ממנה אפשר לבטל אותו; ותעודה שהקובץ שלה בדרך, כי רק ממנה היא חוזרת לממתינות, ועד אז אי אפשר לבטל אותה
  if (where === "sent") {
    docs.push(
      ...(await sql<Doc>`
        select id, doc_no, doc_date::text as doc_date, customer, hash_sent_at::text as hash_sent_at, hash_sent_by, hash_batch,
          hash_status, hash_doc_id, hash_doc_type, hash_error, hash_guard, hash_check, kind
        from deliveries
        where plant_id = ${plantId} and (kind = 'charge' or hash_status = 'sent') and status in ('issued', 'shipped') and hash_sent_at is not null
          and id not in (select jsonb_array_elements_text(${JSON.stringify(docs.map((d) => d.id))}::jsonb))
        order by hash_sent_at desc, doc_no
      `),
    );
  }
  if (!docs.length) return [];
  const ids = docs.map((d) => d.id);
  // המק״ט כמו שייכתב בקובץ: של שורת ההזמנה כשבשורת התעודה אין (hashLinesFor)
  const lines = await sql<{ delivery_id: string; qty: number; item_code: string; spec: string }>`
    select l.delivery_id, l.qty, (case when btrim(l.item_code) in ('', '—') then o.item_code else l.item_code end) as item_code, o.spec
    from delivery_lines l join orders o on o.id = l.order_id and o.plant_id = ${plantId}
    where l.delivery_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
      and l.delivery_id in (select id from deliveries where plant_id = ${plantId})
  `;
  // חומר עזר שחויב על התעודה נכנס לסכום ולבדיקות, כי הוא נשלח באותו מסמך
  const auxes = await auxOnNotes(sql, plantId, ids);
  for (const a of auxes) lines.push({ delivery_id: a.deliveryId, qty: a.qty, item_code: a.itemCode, spec: a.spec });
  const names = [...new Set(docs.map((d) => d.customer))];
  const cards = await sql<{ name: string; customer_no: string; foreign_customer: boolean }>`
    select name, customer_no, foreign_customer from customers
    where plant_id = ${plantId} and name in (select jsonb_array_elements_text(${JSON.stringify(names)}::jsonb))
  `;
  const keyOf = new Map(cards.map((c) => [c.name, (c.customer_no ?? "").trim()]));
  const abroad = new Set(cards.filter((c) => c.foreign_customer).map((c) => c.name));
  const byDoc = new Map<string, typeof lines>();
  for (const l of lines) byDoc.set(l.delivery_id, [...(byDoc.get(l.delivery_id) ?? []), l]);
  return docs.map((d) => {
    const own = byDoc.get(d.id) ?? [];
    const abroadNote = abroad.has(d.customer) || own.some((l) => parseSpec(l.spec).foreign === "כן");
    const priced = own.map((l) => ({ qty: Number(l.qty), price: Number(parseSpec(l.spec).unitPrice) || 0, item: l.item_code }));
    const key = keyOf.get(d.customer) ?? "";
    const problems = [
      ...(key ? [] : ["חסר מס׳ לקוח בכרטיס הלקוח — בחשבשבת אין חשבון בשם"]),
      // לא עוצרת: שורה בלי מחיר נשלחת במחיר 0 (בעלים 24.11). מחיר מההזמנה בחשבשבת, אם יש, ממלא אותה בשליחה
      ...(priced.some((l) => !(l.price > 0)) ? ["שורה בלי מחיר — במחיר 0, אלא אם יש מחיר בהזמנה בחשבשבת"] : []),
      // "—" הוא מה שנשמר בשורת הזמנה בלי מק״ט: גם הוא בלי מק״ט
      ...(priced.some((l) => isNoItemCode(l.item)) ? ["שורה בלי מק״ט"] : []),
      ...(own.length ? [] : ["תעודה בלי שורות"]),
      ...(abroadNote ? [FOREIGN_NOTE] : []),
      // ההערה "נשלחת במחיר 0: מק״ט" מהבדיקה כבר נאמרה בשורה למעלה: כאן רק מה שעוצר או מעיר
      ...(where === "pending" && splitGuardText(d.hash_guard ?? "").rest ? [splitGuardText(d.hash_guard ?? "").rest] : []),
    ];
    return {
      id: d.id,
      docNo: d.doc_no,
      docDate: d.doc_date,
      customer: d.customer,
      customerKey: key,
      lines: own.length,
      value: Math.round(priced.reduce((s, l) => s + l.qty * l.price, 0) * 100) / 100,
      problems,
      aux: auxes.filter((a) => a.deliveryId === d.id).map((a) => `${a.itemCode} × ${heNum(a.qty)}`),
      kind: d.kind,
      sentAt: d.hash_sent_at ?? "",
      sentBy: d.hash_sent_by,
      batch: d.hash_batch,
      hashStatus: d.hash_status,
      hashDocId: d.hash_doc_id === null ? null : Number(d.hash_doc_id),
      hashDocType: d.hash_doc_type === null ? null : Number(d.hash_doc_type),
      hashError: d.hash_error,
      guard: d.hash_guard,
      check: d.hash_check,
    };
  });
}

/** השורות של תעודה כמו שהן נכנסות לקובץ, ומה תוקן בהן: אותם תיקונים כמו בקליטה האוטומטית (rules/hash-fit, CTO 24.11) */
async function preparedFor(sql: Sql, plantId: string, id: string) {
  return prepareNote(await hashLinesFor(sql, plantId, id));
}

async function fileFor(sql: Sql, plantId: string, ids: string[]): Promise<{ doc: string; prm: string }> {
  const all: HashLine[] = [];
  for (const id of ids) all.push(...(await preparedFor(sql, plantId, id)).lines);
  if (!all.length) throw new MesError("אין בתעודות שנבחרו שורות לחשבשבת");
  try {
    return buildHashMove(all, new Date().toISOString());
  } catch (error) {
    // מחיר שלא נכנס לשורה 24 (לא קורה מאז 24.11: תעודת יצוא במחיר 0): התעודה לא נבנית, והמסך אומר איזה
    if (error instanceof PriceDoesNotFit) throw new MesError(error.message);
    throw error;
  }
}

const idsOf = (input: unknown) => {
  const list = obj(input).ids;
  return (Array.isArray(list) ? list : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 300);
};

export const listHashExport = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<HashExportView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      return { pending: await rowsOf(sql, member.plantId, "pending"), sent: await rowsOf(sql, member.plantId, "sent") };
    });
  });

export const exportHash = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ids: idsOf(input) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HashFile>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.ids.length) throw new MesError("לא נבחרו תעודות");
      return withTransaction(async (sql) => {
        const docs = await sql<{ id: string; doc_no: string; status: string; hash_sent_at: string | null; foreign: boolean; kind: string; pod_name: string; pod_method: string; hash_release_at: string | null }>`
          select id, doc_no, status, hash_sent_at::text as hash_sent_at, kind, pod_name, coalesce(pod_method, '') as pod_method, hash_release_at::text as hash_release_at,
            (exists (select 1 from delivery_lines l join orders o on o.id = l.order_id where l.delivery_id = deliveries.id and o.spec like '%"foreign":"כן"%')
              or exists (select 1 from orders a where a.aux_delivery_id = deliveries.id and a.spec like '%"foreign":"כן"%')
              or exists (select 1 from customers c where c.plant_id = deliveries.plant_id and c.name = deliveries.customer and c.foreign_customer)) as foreign
          from deliveries
          where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(data.ids)}::jsonb))
          order by doc_date, doc_no
          for update
        `;
        const skipped = docs
          .filter((d) => !SENDABLE.includes(d.status) || d.hash_sent_at || d.foreign)
          .map((d) => ({ docNo: d.doc_no, why: d.foreign ? FOREIGN_NOTE : d.hash_sent_at ? `כבר נשלחה לחשבשבת (${fmtDateTime(d.hash_sent_at)})` : d.status === "cancelled" ? "מבוטלת" : "עוד לא הונפקה" }));
        // שער חשבשבת (LOGIX שלב 3): כשהמתג דולק, תעודה לא חתומה ובלי אישור מנהל לא נכנסת לקובץ. כבוי — כמו קודם
        const { hashGateOn } = await import("@/lib/mes/logix-partial.server");
        const gate = await hashGateOn(sql, member.plantId);
        const gated = (d: (typeof docs)[number]) => (gate ? hashGateBlock({ kind: d.kind, status: d.status, podName: d.pod_name, podMethod: d.pod_method, hashReleaseAt: d.hash_release_at }) : null);
        for (const d of docs) {
          const why = SENDABLE.includes(d.status) && !d.hash_sent_at && !d.foreign ? gated(d) : null;
          if (why) skipped.push({ docNo: d.doc_no, why });
        }
        const open = docs.filter((d) => SENDABLE.includes(d.status) && !d.hash_sent_at && !d.foreign && !gated(d));
        // אותה בדיקה של הקליטה האוטומטית. בעצירה: תעודה בעייתית לא נכנסת לקובץ
        const block = (await sql<{ guard_mode: string }>`select guard_mode from hash_sync where plant_id = ${member.plantId}`)[0]?.guard_mode === "block";
        const warnings: string[] = [];
        const kept: typeof open = [];
        // הפקעות של שורות במחיר 0 בכל תעודה: משימת המחיר של ההזמנה נשארת פתוחה אחרי השליחה (order-price-alert.server.ts)
        const zeroJobs = new Map<string, string[]>();
        const fixedOf = new Map<string, string[]>();
        for (const d of open) {
          const { lines, fixed } = await preparedFor(sql, member.plantId, d.id);
          zeroJobs.set(d.id, lines.filter((l) => !(l.price > 0) && l.priceMissing !== false).map((l) => l.jobNo));
          fixedOf.set(d.id, fixed);
          const found = guardNote(lines, {});
          found.warn.push(...fixed);
          // מה שאי אפשר לשלוח (שורה בלי מק״ט, מפתח ארוך...) עוצר בכל מצב, כמו בקליטה האוטומטית; מה שאפשר תוקן ונאמר
          const stops = block ? found.stop : (found.hard ?? []);
          if (stops.length) skipped.push({ docNo: d.doc_no, why: stops.join(" · ") });
          else kept.push(d);
          if (guardText(found) && !stops.length) warnings.push(`${d.doc_no}: ${guardText(found)}`);
        }
        if (!kept.length) throw new MesError(skipped.length ? `אין מה לשלוח: ${skipped.map((s) => `${s.docNo} ${s.why}`).join(" · ")}` : "התעודות לא נמצאו");
        const file = await fileFor(sql, member.plantId, kept.map((d) => d.id));
        const batch = `${fmtDateTime(new Date())} · ${kept.length} תעודות`;
        await sql`
          update deliveries set hash_sent_at = now(), hash_sent_by = ${member.displayName}, hash_batch = ${batch}
          where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(kept.map((d) => d.id))}::jsonb))
        `;
        for (const d of kept) await logDeliveryEvent(member.plantId, d.id, "hash", `נשלחה לחשבשבת · ${batch}`, member.displayName, sql);
        for (const d of kept) for (const text of fixedOf.get(d.id) ?? []) await logDeliveryEvent(member.plantId, d.id, "hash", text.slice(0, 900), member.displayName, sql);
        for (const d of kept) if (zeroJobs.get(d.id)?.length) await markSentAtZero(sql, member.plantId, d.id, d.doc_no, zeroJobs.get(d.id)!);
        return { ...file, count: kept.length, batch, skipped, warnings };
      });
    });
  });

export const downloadHashBatch = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ batch: str(obj(input).batch, 120) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HashFile>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const docs = await sql<{ id: string }>`
        select id from deliveries
        where plant_id = ${member.plantId} and hash_batch = ${data.batch} and hash_batch <> '' and status in ('issued', 'shipped')
        order by doc_date, doc_no
      `;
      if (!docs.length) throw new MesError("האצווה לא נמצאה");
      const file = await fileFor(sql, member.plantId, docs.map((d) => d.id));
      return { ...file, count: docs.length, batch: data.batch, skipped: [], warnings: [] };
    });
  });

export const markHashSent = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ids: idsOf(input), sent: obj(input).sent === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (!data.ids.length) throw new MesError("לא נבחרו תעודות");
      const count = await withTransaction(async (sql) => {
        const list = JSON.stringify(data.ids);
        const changed = data.sent
          ? await sql<{ id: string }>`
              update deliveries set hash_sent_at = now(), hash_sent_by = ${member.displayName}, hash_batch = ''
              where plant_id = ${member.plantId} and status in ('issued', 'shipped') and hash_sent_at is null
                and id in (select jsonb_array_elements_text(${list}::jsonb))
              returning id
            `
          : await sql<{ id: string }>`
              update deliveries set hash_sent_at = null, hash_sent_by = '', hash_batch = '',
                hash_status = '', hash_error = '', hash_doc_id = null, hash_doc_type = null, hash_imported_at = null, hash_guard = '', hash_check = ''
              where plant_id = ${member.plantId} and hash_sent_at is not null and hash_status <> 'imported'
                and id in (select jsonb_array_elements_text(${list}::jsonb))
              returning id
            `;
        const text = data.sent ? "סומנה: כבר בחשבשבת (בלי קובץ)" : "הוחזרה לממתינות לחשבשבת";
        for (const r of changed) await logDeliveryEvent(member.plantId, r.id, "hash", text, member.displayName, sql);
        return changed.length;
      });
      // אחרי השמירה, כמו בהנפקה: הפעמון מעיר את hash-sync מיד, והוא היה מוריד את הדגל ולא מוצא כלום
      if (!data.sent && count) await wantHashSync(member.plantId);
      return count;
    });
  });

/**
 * שליחה חוזרת של תעודה אחת (תיקון חירום 23.11, D): בעלים ואדמיניסטרציה. מחזירה אותה לתור, והסוכן בודק בחשבשבת שאין כבר מסמך כזה.
 * בלי שליחה בכמות. הלוגיקה והמגבלות ב־hash-resend.server (נטען בתוך הפעולה: .server לא נטען ברמה העליונה בקובץ שהדפדפן מגיע אליו)
 */
export const resendHashNote = createServerFn({ method: "POST" })
  .validator((input: unknown) => resendInput(input))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; docNo: string; state: "queued" | "already-queued"; note: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const { resendNoteCore } = await import("@/lib/mes/hash-resend.server");
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      const sql = await getSql();
      try {
        const r = await resendNoteCore({ plantId: member.plantId, userId: member.userId, displayName: member.displayName }, data);
        await logUserAction(sql, member, "hashResend", data, [r.id], { after: r.state });
        return r;
      } catch (e) {
        await logUserAction(sql, member, "hashResend", data, [], { reason: `סירוב: ${e instanceof Error ? e.message : "שגיאה"}`.slice(0, 280) });
        throw e;
      }
    });
  });

/** הבעלים נותן / לוקח מהבוט את הרשאת השליחה החוזרת (scope hash:write). רק הבעלים */
export const setLogisticsBotHashScope = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ on: obj(input).on === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const { setHashScope } = await import("@/lib/mes/hash-resend.server");
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      const { before, after } = await setHashScope(member.plantId, data.on);
      await logUserAction(await getSql(), member, "setLogisticsBotHashScope", data, [], { before, after });
      return after;
    });
  });

/* ───────────── קליטה אוטומטית (בעלים 30.10.2026: "אני מעוניין במערכת אוטומטית - ללא לחיצה על הייבוא") ───────────── */

export type HashSyncStatus = {
  connected: boolean;
  mode: string;
  computer: string;
  lastSeen: string;
  lastError: string;
  lastReport: { batch?: string; at?: string; imported?: number; failed?: number; diag?: HashDiag; run?: HashRun; check?: HashCheck; priceHeld?: { docNo: string; reason: string; detail: string }[] } | null;
  /** הבדיקה לפני השליחה: warn מתריעה ושולחת · block עוצרת תעודה בעייתית */
  guardMode: string;
  /** מי שינה לאחרונה את מצב הקליטה / הבדיקה / המפתח, ומתי (שעה בלבד אם היום). null: עוד לא שונה מאז שהיומן קיים */
  lastChange: HashSettingChange | null;
};

export const hashSyncStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<HashSyncStatus>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const row = (
        await sql<{ mode: string; computer: string; last_seen: string | null; last_error: string; last_report: string; guard_mode: string }>`
          select mode, computer, last_seen::text as last_seen, last_error, last_report, guard_mode from hash_sync where plant_id = ${member.plantId}
        `
      )[0];
      const lastChange = await lastHashSettingChange(sql, member.plantId);
      if (!row) return { connected: false, mode: "off", computer: "", lastSeen: "", lastError: "", lastReport: null, guardMode: "warn", lastChange };
      let report: HashSyncStatus["lastReport"] = null;
      try {
        const parsed = JSON.parse(row.last_report || "{}") as HashSyncStatus["lastReport"];
        report = parsed && Object.keys(parsed).length ? parsed : null;
      } catch {
        report = null;
      }
      return { connected: true, mode: row.mode, computer: row.computer, lastSeen: row.last_seen ? fmtDateTime(row.last_seen) : "", lastError: row.last_error, lastReport: report, guardMode: row.guard_mode, lastChange };
    });
  });

/** מפתח חדש לסקריפט בשרת חשבשבת — מוצג פעם אחת, והקודם מפסיק לעבוד. בעלים בלבד; מתחיל תמיד בבדיקה (dry) */
export const createHashToken = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ token: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const { randomBytes } = await import("node:crypto");
      const { hashToken } = await import("@/lib/mes/print-agent");
      const token = `nhs_${randomBytes(24).toString("hex")}`;
      const tokenHash = await hashToken(token);
      // השינוי והרישום ביומן — יחד או בכלל לא. הערך של המפתח לא נרשם
      await withTransaction(async (sql) => {
        const before = (await sql<{ mode: string }>`select mode from hash_sync where plant_id = ${member.plantId} for update`)[0]?.mode ?? "";
        await sql`
          insert into hash_sync (plant_id, token_hash, mode) values (${member.plantId}, ${tokenHash}, 'dry')
          on conflict (plant_id) do update set token_hash = excluded.token_hash, mode = 'dry', last_error = ''
        `;
        // מפתח חדש = התחלה מחדש: מצב כרטיסי פריט שנשאר מהריצה הקודמת לא נחשב תקוע
        await mergeLastReport(sql, member.plantId, { cardsPhase: undefined });
        await logHashSetting(sql, member, "hash.token", { from: before ? `מפתח קודם · ${before}` : "אין חיבור", to: "מפתח חדש · dry" });
      });
      return { token };
    });
  });

/** off — כבוי · dry — קבצים לבדיקה בלבד · live — קולט. בעלים בלבד */
export const setHashSyncMode = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ mode: str(obj(input).mode, 10) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      if (!["off", "dry", "live"].includes(data.mode)) throw new MesError("מצב לא מוכר");
      const mode = await withTransaction(async (sql) => {
        const before = (await sql<{ mode: string }>`select mode from hash_sync where plant_id = ${member.plantId} for update`)[0];
        if (!before) throw new MesError("עוד אין חיבור לשרת חשבשבת — יוצרים מפתח קודם");
        await sql`update hash_sync set mode = ${data.mode} where plant_id = ${member.plantId}`;
        // רק שינוי אמיתי נרשם: בחירה חוזרת של אותו מצב לא מוסיפה שורה
        if (before.mode !== data.mode) {
          // כיבוי / מעבר לבדיקה ואז חזרה: שלב כרטיסי פריט ישן (#119) לא נחשב "תקוע" ולא דורס את הודעת השגיאה בחזרה ל־live
          await mergeLastReport(sql, member.plantId, { cardsPhase: undefined });
          await logHashSetting(sql, member, "hash.mode", { from: before.mode, to: data.mode });
        }
        return data.mode;
      });
      if (mode !== "off") await wantHashSync(member.plantId);
      return mode;
    });
  });

/** הבדיקה לפני השליחה (בעלים 2.11: "בהתחלה רק תתריע"): warn מתריעה ושולחת · block עוצרת תעודה בעייתית. בעלים בלבד */
export const setHashGuardMode = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ mode: str(obj(input).mode, 10) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      if (!["warn", "block"].includes(data.mode)) throw new MesError("מצב לא מוכר");
      const guard = await withTransaction(async (sql) => {
        const before = (await sql<{ guard_mode: string }>`select guard_mode from hash_sync where plant_id = ${member.plantId} for update`)[0];
        if (!before) throw new MesError("עוד אין חיבור לשרת חשבשבת — יוצרים מפתח קודם");
        await sql`update hash_sync set guard_mode = ${data.mode} where plant_id = ${member.plantId}`;
        if (before.guard_mode !== data.mode) await logHashSetting(sql, member, "hash.guard", { from: before.guard_mode, to: data.mode });
        return data.mode;
      });
      await wantHashSync(member.plantId);
      return guard;
    });
  });
