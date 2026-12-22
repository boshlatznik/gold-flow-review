/**
 * התאמת כמויות מול חשבשבת (בעלים 1.11.2026: "תבדוק איזה תעודות יצאו בחשבשבת של הזמנות שנמצאות בממתין למשלוח (או באיזורים
 * אחרים במערכת הישנה) - תתאים את הכמויות", ואחרי הדוח: "מאשר הכל").
 *
 * בתקופת המעבר איש ה־IT לשעבר הפיק תעודות בחשבשבת והמערכת הישנה לא ירדה מהן, אז פקעות "ממתינות" למשהו שכבר יצא. הקובץ נבנה מהשוואה
 * לחשבשבת (מספר פקע = מזהה שורת ההזמנה, StockMoves.ID) ולכל פקע רושם כאן:
 * • אספקה: תעודה במצב נשלחה, מסומנת שכבר בחשבשבת — כדי שלעולם לא תישלח לשם שוב. הכמות נכנסת ליומן המלאי כרגיל.
 *   פקע שיצאה בתעודה אחת: מסמך H<מספר בחשבשבת>, ופקע נוספת באותה תעודה נכנסת אליו כשורה (בעלים 3.11: תעודה אחת = מסמך אחד).
 *   פקע שיצאה בכמה תעודות: מסמך H<פקע>.
 * • בלי תעודה משלה ("על שורה אחרת של אותה הזמנה"): לא נרשם כלום (nodoc), בודקים ביד. פקע 191911 (בעלים 15.11): נרשמו 4,850
 *   שיצאו, בחשבשבת לא יצאה להזמנה אף תעודה, והמחסן הראה 18,150 במקום 23,000 שעל המשטח.
 * • יצאה במלואה (full): הפקע נסגרת ויוצאת מהממתינות, גם אם עמדה בתחנה אחרת.
 * • יצאה חלקית (part): הפקע נשארת, והכמות הנותרת מתעדכנת. כשבחשבשבת יצא יותר ממה שהפקע יכולה לתת (limit ב־stock.ts), הכמות
 *   עולה לכמות ההזמנה — אחרת הפקע הייתה נעלמת מהממתינות עם יתרה לספק. פקע ישנה שעוד בתחנות לא עולה: מה שדווח מאחר, לא חסר.
 *
 * הרצה חוזרת בטוחה: פקע שכבר יש לה שורה במסמך H — מדלגים. בעלים בלבד. בלי apply — תצוגה מקדימה שלא כותבת כלום.
 *
 * לא עושה: לא פונה לחשבשבת ולא מחשב את ההשוואה — מקבל אותה מוכנה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, num, obj, requireMember, requireRole, settle, str } from "./core";
import { israelYmd } from "@/lib/mes/rules/dates";
import type { Result } from "./core";
import { logDeliveryEvent } from "./delivery-desk";
import { captureSnap, writeMovement } from "./movements";
import { stockByOrder } from "./stock";
import { notesInText, singleNoteText } from "@/lib/mes/rules/hash-note-merge";
import { lateRemainders } from "@/lib/mes/rules/pallet-reopen";
import { excludedJob } from "@/lib/mes/rules/ship-hash-recon";

export type ReconcileDoc = { n: string; q: number; d: string };
/**
 * expect (ממתין למשלוח מול חשבשבת, the owner 1.12): השמירה של סגירה שנבנתה מבדיקה — הפקע עדיין משוחררת, בשלב פעיל בתחנה הזו ועם אותה כמות.
 * משהו השתנה מאז הבדיקה: לא נרשם כלום (changed), ובודקים שוב. reason: נכנס ליומן הפקע והתעודה
 */
export type ReconcileInput = {
  job: string;
  cat: "full" | "part";
  qty: number;
  docs: ReconcileDoc[];
  /** הפרטים של השורה בתעודה בחשבשבת */
  details?: string;
  expect?: { center: string; qty: number };
  reason?: string;
};
export type ReconcileLine = {
  job: string;
  customer: string;
  item: string;
  /** close: נסגרת · update: הכמות מתעדכנת · missing: אין פקע כזו · done: כבר נרשם · nodoc: בלי תעודה משלה, לא נרשם · excluded: הבעלים אמר לא לגעת (rules/ship-hash-recon.ts), לא נרשם · changed: הפקע לא כמו בבדיקה (expect), לא נרשם */
  action: "close" | "update" | "missing" | "done" | "nodoc" | "changed" | "excluded";
  qty: number;
  before: { available: number; remaining: number };
  after: { available: number; remaining: number };
  /** הכמות במחסן עולה לכמות ההזמנה */
  raised: boolean;
  /** סגירה (full): משטחים של הפקע שנוצרו אחרי התעודה האחרונה של ההזמנה — לא נסגרים, ונשארים בממתין למשלוח (rules/pallet-reopen.ts) */
  skipped?: { woNo: string; createdAt: string }[];
  /** תאריך שלא ניתן לקרוא (התעודה האחרונה / יצירת משטח): לא נסגר כלום, ובודקים ידנית */
  skipProblem?: "last-note-date" | "pallet-date";
};
export type ReconcileResult = { applied: boolean; lines: ReconcileLine[] };

const MAX_ROWS = 400;

/** "83406 (540, 25.10.26) · 83413 (540, 26.10.26)": עד max תעודות */
function docsText(docs: ReconcileDoc[], max: number): string {
  const dm = (d: string) => `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(2, 4)}`;
  const shown = docs.slice(0, max).map((d) => `${d.n} (${d.q.toLocaleString("he-IL")}, ${dm(d.d)})`).join(" · ");
  return docs.length > max ? `${shown} · ועוד ${docs.length - max}` : shown;
}

/**
 * משטחים שנרשמו ממה שעמד במחסן (own_qty 0) ונסגרים עם הפקע, אחרי הפרדה: מי נוצר אחרי התעודה האחרונה של ההזמנה — מדלגים עליו.
 * התעודה האחרונה: תעודה פעילה של ההזמנה (שנוצרה כאן: מועד ההנפקה; מחשבשבת H…: סוף יום התעודה), או התעודה שנרשמת עכשיו (lastDoc, yyyyMMdd)
 */
export async function strandedOf(sql: Sql, woId: string, orderId: string, lastDoc?: string) {
  const cands = await sql<{ id: string; wo_no: string; created_at: string }>`
    select p.dest_wo_id as id, w.wo_no, p.created_at::text as created_at
    from pallets p join work_orders w on w.id = p.dest_wo_id
    where p.source_wo_id = ${woId} and p.own_qty = 0 and p.dest_wo_id is not null
  `;
  const last = (
    await sql<{ at: string | null }>`
      select max(case when d.doc_no like 'H%' then ((d.doc_date + 1)::timestamp at time zone 'Asia/Jerusalem') else d.issued_at end)::text as at
      from deliveries d join delivery_lines l on l.delivery_id = d.id
      where l.order_id = ${orderId} and d.status <> 'cancelled' and coalesce(d.kind, 'note') <> 'charge'
    `
  )[0]?.at ?? null;
  const incoming = lastDoc ? `${lastDoc.slice(0, 4)}-${lastDoc.slice(4, 6)}-${lastDoc.slice(6, 8)}T23:59:59+02:00` : null;
  // תאריך שלא ניתן לקרוא עובר כמו שהוא ל־lateRemainders: שם הוא עוצר את הסגירה (לא ברירת מחדל הרסנית)
  const dates = [last, incoming].filter((x): x is string => Boolean(x));
  const bad = dates.find((x) => !Number.isFinite(Date.parse(x)));
  const lastAt = bad ?? dates.sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1) ?? null;
  const { close, skipped, problem } = lateRemainders(cands.map((c) => ({ woId: c.id, woNo: c.wo_no, createdAt: c.created_at })), lastAt);
  return { close, skipped, problem };
}

async function reconcileRow(sql: Sql, member: { plantId: string; userId: string; displayName: string }, row: ReconcileInput, apply: boolean): Promise<ReconcileLine> {
  const none = { available: 0, remaining: 0 };
  const wo = (
    await sql<{ id: string; qty: number; status: string; legacy_no: string | null; order_id: string; customer: string; item_code: string; description: string; order_no: string; job_no: string; qty_ordered: number }>`
      select w.id, (w.qty + w.boxed_here) as qty, w.status, w.legacy_no, w.order_id, o.customer, o.item_code, o.description, o.order_no, o.job_no, o.qty_ordered
      from work_orders w join orders o on o.id = w.order_id
      where w.plant_id = ${member.plantId} and (w.wo_no = ${row.job} or w.legacy_no = ${row.job})
      order by (w.wo_no = ${row.job}) desc
      limit 1
    `
  )[0];
  if (!wo) return { job: row.job, customer: "", item: "", action: "missing", qty: row.qty, before: none, after: none, raised: false };
  const jobDocNo = `H${row.job}`;
  // גם אחרי שאוחד למסמך של התעודה: הפקע כבר רשומה כשורה שם
  const had = (
    await sql<{ id: string }>`
      select d.id from deliveries d where d.plant_id = ${member.plantId} and d.doc_no like 'H%'
        and (d.doc_no = ${jobDocNo} or exists (select 1 from delivery_lines l where l.delivery_id = d.id and l.job_no in (${row.job}, ${wo.job_no})))
      limit 1
    `
  )[0];
  const stock = (await stockByOrder(member.plantId, [wo.order_id], sql)).get(wo.order_id) ?? { ready: 0, upTo: 0, taken: 0, available: 0, limit: 0 };
  const ordered = Number(wo.qty_ordered);
  const before = { available: stock.available, remaining: Math.max(0, ordered - stock.taken) };
  const base = { job: row.job, customer: wo.customer, item: wo.item_code, qty: row.qty, before };
  if (had) return { ...base, action: "done", after: before, raised: false };
  // חוק קשיח (CTO 1.12): א. לקוח יא, פקע 190453 / פריט 85681 — לא נסגרת מבדיקת ממתין למשלוח (שורה עם expect). קובץ התאמה ידני של הבעלים
  // (כמו ההתאמה של 1.11, שרשמה 8,000 על 190453) נשאר כמו שהיה
  if (row.expect && excludedJob({ customer: wo.customer, itemCode: wo.item_code, woNo: row.job, jobNo: wo.job_no })) return { ...base, action: "excluded", after: before, raised: false };
  if (row.expect) {
    const at = (
      await sql<{ n: number }>`select count(*)::int as n from route_steps where work_order_id = ${wo.id} and center_id = ${row.expect.center} and status = 'active'`
    )[0]?.n ?? 0;
    if (wo.status !== "released" || at === 0 || Number(wo.qty) !== row.expect.qty) return { ...base, action: "changed", after: before, raised: false };
  }
  // כמות בלי תעודה: אין ממה לדעת שהיא יצאה מהפקע הזו
  if (!row.docs.length) return { ...base, action: "nodoc", after: before, raised: false };

  const close = row.cat === "full";
  const takenAfter = stock.taken + row.qty;
  // מה שפתוח בפקע: בישנה הכמות שלה, ולא מה שדווח שיוצר — העלאה משנה את החישוב, לא את הדיווח
  const opened = (wo.legacy_no ?? "").trim() ? Number(wo.qty) : stock.upTo;
  // חלקית, בתחנת המשלוח: יצא יותר ממה שהפקע יכולה לתת ועוד נשאר לספק
  const raised = !close && stock.upTo > 0 && row.qty > stock.limit && ordered > takenAfter && ordered > opened;
  const readyAfter = close ? Math.max(0, stock.ready - Number(wo.qty)) : raised ? ordered : stock.ready;
  const after = { available: Math.max(0, readyAfter - takenAfter), remaining: close ? 0 : Math.max(0, ordered - takenAfter) };
  // יתרה / שארית לא סוגרת משטח שנוצר אחרי התעודה האחרונה של ההזמנה (התעודות שכבר רשומות כאן, והתעודה שנרשמת עכשיו מחשבשבת)
  const lastDoc = row.docs.map((d) => d.d).filter((d) => /^\d{8}$/.test(d)).sort().at(-1);
  const split: Awaited<ReturnType<typeof strandedOf>> = close ? await strandedOf(sql, wo.id, wo.order_id, lastDoc) : { close: [], skipped: [], problem: undefined };
  const line: ReconcileLine = { ...base, action: close ? "close" : "update", after, raised, ...(split.skipped.length ? { skipped: split.skipped.map((p) => ({ woNo: p.woNo, createdAt: p.createdAt })), ...(split.problem ? { skipProblem: split.problem } : {}) } : {}) };
  if (!apply) return line;

  const docDate = lastDoc ? `${lastDoc.slice(0, 4)}-${lastDoc.slice(4, 6)}-${lastDoc.slice(6, 8)}` : israelYmd();
  const lineId = crypto.randomUUID();
  const name = member.displayName;
  // תעודה אחת בחשבשבת = מסמך אחד: פקע נוספת באותה תעודה נכנסת למסמך שכבר קיים
  const single = row.docs.length === 1 ? row.docs[0]! : null;
  const noteDocs = single
    ? await sql<{ id: string; customer: string; internal_note: string; hash_note_no: string }>`
        select id, customer, internal_note, hash_note_no from deliveries where plant_id = ${member.plantId} and (hash_note_no = ${single.n} or doc_no = ${`H${single.n}`})
      `
    : [];
  const sameNote = noteDocs.find((d) => d.hash_note_no === single?.n && d.customer === wo.customer);
  let id = sameNote?.id ?? "";
  if (sameNote && single) {
    const prior = notesInText(sameNote.internal_note)?.[0]?.q ?? 0;
    await sql`update deliveries set internal_note = ${singleNoteText(single.n, prior + single.q, single.d)} where id = ${sameNote.id}`;
  } else {
    // מספר תפוס, או אותו מספר אצל לקוח אחר (סדרות שונות בחשבשבת): מסמך של הפקע, בלי לקשור למספר
    const noteNo = single && !noteDocs.length ? single.n : "";
    id = crypto.randomUUID();
    await sql`
      insert into deliveries (id, plant_id, doc_no, customer, status, created_by, created_by_name, doc_date, issued_at, issued_by_name, shipped_at, shipped_by_name,
                              internal_note, hash_sent_at, hash_sent_by, hash_status, hash_imported_at, hash_note_no)
      values (${id}, ${member.plantId}, ${noteNo ? `H${noteNo}` : jobDocNo}, ${wo.customer}, 'shipped', ${member.userId}, ${name}, ${docDate}::date, now(), ${name}, now(), ${name},
              ${`יצא בחשבשבת: ${docsText(row.docs, 200)}`.slice(0, 2000)}, now(), ${name}, 'imported', now(), ${noteNo})
    `;
  }
  await sql`
    insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no, details)
    values (${lineId}, ${id}, ${wo.order_id}, ${wo.item_code}, ${wo.description}, ${row.qty}, ${wo.order_no}, ${wo.job_no}, ${row.details ?? ""})
  `;
  await sql`
    insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind, created_by_name)
    values (${`mv-${lineId}`}, ${member.plantId}, ${id}, ${lineId}, ${wo.order_id}, ${wo.job_no}, ${wo.item_code}, ${row.qty}, 'issue', ${name})
  `;
  const why = row.reason ? ` · ${row.reason}` : "";
  await logDeliveryEvent(member.plantId, id, "ship", `נרשמה מחשבשבת · ${docsText(row.docs, 12)}${why}`.slice(0, 400), name, sql);
  const snap = await captureSnap(member.plantId, wo.id, sql);
  if (close) {
    await sql`update route_steps set status = 'done' where work_order_id = ${wo.id} and status in ('active', 'pending')`;
    // legacy_shipped: העודף שנרשם במחסן לא נשאר "ממתין"
    await sql`update work_orders set status = 'done', legacy_shipped = true where id = ${wo.id}`;
    // משטחים שנרשמו ממה שעמד במחסן: גם הם יצאו, אחרת הם נשארים בתור בלי שאפשר לסרוק אותם
    const stranded = JSON.stringify(split.close.map((p) => p.woId));
    await sql`update route_steps set status = 'done' where work_order_id in (select jsonb_array_elements_text(${stranded}::jsonb)) and status in ('active', 'pending')`;
    await sql`update work_orders set status = 'done', legacy_shipped = true where id in (select jsonb_array_elements_text(${stranded}::jsonb)) and status = 'released'`;
    await writeMovement(member.plantId, wo.id, member.userId, "shipped", `יצאה ללקוח בחשבשבת · ${docsText(row.docs, 12)}${why}`.slice(0, 400), snap, sql);
  } else {
    if (raised) await sql`update work_orders set qty = qty + ${ordered - opened} where id = ${wo.id}`;
    await writeMovement(member.plantId, wo.id, member.userId, "delivered", `יצא בחשבשבת ${row.qty.toLocaleString("he-IL")} יח׳ · ${docsText(row.docs, 12)}${why}`.slice(0, 400), snap, sql);
  }
  return line;
}

export const hashReconcile = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const rows = Array.isArray(o.rows) ? o.rows : [];
    return {
      apply: o.apply === true,
      rows: rows.slice(0, MAX_ROWS + 1).map((r): ReconcileInput => {
        const row = obj(r);
        const docs = Array.isArray(row.docs) ? row.docs : [];
        const expect = row.expect && typeof row.expect === "object" ? obj(row.expect) : null;
        return {
          job: str(row.job, 40),
          cat: row.cat === "full" ? "full" : "part",
          qty: Math.max(0, Math.round(num(row.qty))),
          details: str(row.details, 200),
          ...(expect ? { expect: { center: str(expect.center, 20), qty: Math.round(num(expect.qty)) } } : {}),
          ...(row.reason ? { reason: str(row.reason, 120) } : {}),
          docs: docs.map((d) => {
            const doc = obj(d);
            return { n: str(doc.n, 30), q: Math.round(num(doc.q)), d: str(doc.d, 8) };
          }),
        };
      }),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ReconcileResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // בעלים בלבד
      requireRole(member);
      const rows = data.rows.filter((r) => r.job && r.qty > 0);
      if (!rows.length) throw new MesError("אין בקובץ פקעות להתאמה");
      if (rows.length > MAX_ROWS) throw new MesError(`עד ${MAX_ROWS} פקעות בקובץ`);
      if (!data.apply) {
        const sql = await getSql();
        const lines: ReconcileLine[] = [];
        for (const row of rows) lines.push(await reconcileRow(sql, member, row, false));
        return { applied: false, lines };
      }
      // הכל או כלום
      return withTransaction(async (sql) => {
        const lines: ReconcileLine[] = [];
        for (const row of rows) lines.push(await reconcileRow(sql, member, row, true));
        return { applied: true, lines };
      });
    });
  });
