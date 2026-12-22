/**
 * התאמה חד־פעמית לפי מספר (CTO 24.11.2026, 13:17): תעודות שהונפקו ואין להן מזהה מסמך בחשבשבת — ממתינות, נשלחו או נכשלו — נבדקות מול
 * מסמכי תעודת המשלוח בחשבשבת לפי מספר וחשבון (rules/hash-doc-match, אותו כלל של #138). M00008 הייתה ממתינה, ובחשבשבת היא כבר מסמך 10
 * מספר 2600008: בלי ההתאמה הריצה הראשונה במצב live הייתה שולחת אותה שוב.
 *
 * ריצה יבשה (ברירת מחדל): דוח בלבד — נמצאה / לא תואמת (המספר קיים בחשבון או בסוג אחר: בודקים ביד) / חסרה. בלי כתיבה.
 * apply: רק התעודות ששמן ברשימה, ורק אם הן נמצאו גם בריצה הזו: נכתבים מזהה המסמך, הסוג, זמן הקליטה ו"נקלטה", ושורה ביומן התעודה. כך הן
 * לא נשלחות שוב לעולם. אידמפוטנטית: תעודה שכבר יש לה מזהה מסמך לא נוגעים בה. אין כאן שליחה ואין כאן מחיקה.
 *
 * המסמכים מחשבשבת: דרך סוכן הדוחות (hash-query "docs", קבוצת notes, קריאה בלבד) בחלונות של עד 60 יום; חלון שמגיע לתקרת הדוח (1500)
 * נעצר בשגיאה ולא מחזיר דוח חלקי בשקט. בלי מיגרציה: hash_doc_id / hash_doc_type / hash_imported_at כבר קיימים.
 */
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { logDeliveryEvent } from "@/lib/mes/api/delivery-desk";
import { hashDocNumber } from "@/lib/mes/hashavshevet";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { matchNoteDoc, type DocLite } from "@/lib/mes/rules/hash-doc-match";

/** חלון אחד לבקשה (בוט hash/orders מגביל ל־62) */
export const RECONCILE_WINDOW_DAYS = 60;
/** תקרת הדוח בסוכן (DOCS_REPORT_CAP.docs): חלון שהגיע אליה אולי חתוך */
export const RECONCILE_DOCS_CAP = 1500;
/** מכמה ימים לפני התעודה הראשונה מחפשים: תאריך המסמך בחשבשבת יכול להיות שונה מתאריך התעודה */
const MARGIN_DAYS = 14;

export type DocsSource = (window: { from: string; to: string }) => Promise<DocLite[]>;

export type ReconcileRow = {
  id: string;
  docNo: string;
  docNumber: number;
  customer: string;
  customerKey: string;
  date: string;
  /** מצב השליחה אצלנו: waiting (ממתינה), sent, failed */
  hashState: string;
  state: "found" | "mismatch" | "missing";
  doc?: DocLite;
  others?: DocLite[];
};

export type ReconcileReport = {
  ok: true;
  dryRun: boolean;
  from: string;
  to: string;
  checked: number;
  found: number;
  mismatch: number;
  missing: number;
  rows: ReconcileRow[];
  /** apply: מה נכתב עכשיו, ומה לא ולמה */
  applied: string[];
  skipped: { docNo: string; why: string }[];
};

export type ReconcileInput = { apply: string[] };

export function reconcileInput(raw: unknown): ReconcileInput {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const list = Array.isArray(o.apply) ? o.apply : [];
  if (list.length > 200) throw new MesError("apply: up to 200 note numbers in one call");
  return { apply: [...new Set(list.map((v) => String(v ?? "").trim().slice(0, 40)).filter(Boolean))] };
}

type Candidate = { id: string; doc_no: string; customer: string; customer_no: string | null; doc_date: string; hash_status: string; sent: boolean };

/** תעודות שהונפקו ואין להן מזהה מסמך בחשבשבת: ממתינות, נשלחו ולא דווחו, נכשלו */
async function candidates(sql: Sql, plantId: string): Promise<Candidate[]> {
  return sql<Candidate>`
    select d.id, d.doc_no, d.customer, c.customer_no, d.doc_date::text as doc_date, coalesce(d.hash_status, '') as hash_status, d.hash_sent_at is not null as sent
    from deliveries d
    left join lateral (select customer_no from customers c where c.plant_id = d.plant_id and c.name = d.customer limit 1) c on true
    where d.plant_id = ${plantId} and d.kind = 'note' and d.status in ('issued', 'shipped')
      and d.hash_doc_id is null and coalesce(d.hash_status, '') <> 'imported'
    order by d.doc_date, d.doc_no
  `;
}

const stateOf = (c: Candidate) => (c.hash_status === "failed" ? "failed" : c.sent ? "sent" : "waiting");

/** חלונות של עד 60 יום, מהישן לחדש */
export function windowsOf(from: string, to: string): { from: string; to: string }[] {
  const out: { from: string; to: string }[] = [];
  let start = from;
  while (start <= to) {
    const end = addDaysYmd(start, RECONCILE_WINDOW_DAYS - 1) < to ? addDaysYmd(start, RECONCILE_WINDOW_DAYS - 1) : to;
    out.push({ from: start, to: end });
    start = addDaysYmd(end, 1);
  }
  return out;
}

export async function reconcileByNumber(plantId: string, opts: { apply: string[]; source: DocsSource; by: string }): Promise<ReconcileReport> {
  const sql = await getSql();
  const list = await candidates(sql, plantId);
  const today = israelYmd();
  const from = list.length ? addDaysYmd(list[0]!.doc_date.slice(0, 10), -MARGIN_DAYS) : today;
  const docs: DocLite[] = [];
  if (list.length) {
    for (const w of windowsOf(from, today)) {
      const got = await opts.source(w);
      if (got.length >= RECONCILE_DOCS_CAP) throw new MesError(`יותר מ־${RECONCILE_DOCS_CAP} תעודות בחשבשבת בין ${w.from} ל־${w.to}: הדוח היה חלקי, ולכן לא נבדק כלום`);
      docs.push(...got);
    }
  }
  const rows: ReconcileRow[] = list.map((c) => {
    const docNumber = hashDocNumber(c.doc_no);
    const customerKey = (c.customer_no ?? "").trim();
    const match = matchNoteDoc({ docNumber, customerKey }, docs);
    const base = { id: c.id, docNo: c.doc_no, docNumber, customer: c.customer, customerKey, date: c.doc_date.slice(0, 10), hashState: stateOf(c) };
    if (match.state === "found") return { ...base, state: "found" as const, doc: match.doc };
    if (match.state === "mismatch") return { ...base, state: "mismatch" as const, others: match.docs };
    return { ...base, state: "missing" as const };
  });
  const applied: string[] = [];
  const skipped: { docNo: string; why: string }[] = [];
  for (const docNo of opts.apply) {
    const row = rows.find((r) => r.docNo === docNo);
    if (!row) {
      skipped.push({ docNo, why: "not a note waiting for Hashavshevet (no such number, not issued, or already has a document id)" });
      continue;
    }
    if (row.state !== "found" || !row.doc) {
      skipped.push({ docNo, why: row.state === "mismatch" ? "the number is in Hashavshevet under another account or type: check by hand" : "not found in Hashavshevet by number and account" });
      continue;
    }
    const doc = row.doc;
    const wrote = await withTransaction(async (tx) => {
      const done = await tx<{ id: string }>`
        update deliveries set hash_doc_id = ${doc.id}, hash_doc_type = ${doc.type}, hash_imported_at = now(), hash_status = 'imported', hash_error = '',
               hash_sent_at = coalesce(hash_sent_at, now()), hash_sent_by = case when coalesce(hash_sent_by, '') = '' then ${opts.by} else hash_sent_by end
        where plant_id = ${plantId} and id = ${row.id} and hash_doc_id is null and coalesce(hash_status, '') <> 'imported'
        returning id
      `;
      if (!done.length) return false;
      // משימת "לא נשלחה לחשבשבת" של התעודה (hash-held:<id>, תוכנית A), אם יש: התעודה כבר בחשבשבת ולא תיכנס לריצה, אז היא לא תיסגר שם
      await tx`update tasks set status = 'done', done_at = now(), updated_at = now() where plant_id = ${plantId} and status <> 'done' and rule_id = ${`hash-held:${row.id}`}`;
      await logDeliveryEvent(
        plantId,
        row.id,
        "חשבשבת",
        `נמצאה בחשבשבת לפי מספר וחשבון: מסמך ${doc.type} מספר ${doc.number}, מזהה ${doc.id}, חשבון ${row.customerKey}. סומנה כנקלטה — בלי שליחה, ולא תישלח שוב (התאמה לפי מספר, CTO 24.11)`,
        opts.by,
        tx,
      );
      return true;
    });
    if (wrote) applied.push(docNo);
    else skipped.push({ docNo, why: "already has a document id (nothing changed)" });
  }
  return {
    ok: true,
    dryRun: opts.apply.length === 0,
    from,
    to: today,
    checked: rows.length,
    found: rows.filter((r) => r.state === "found").length,
    mismatch: rows.filter((r) => r.state === "mismatch").length,
    missing: rows.filter((r) => r.state === "missing").length,
    rows,
    applied,
    skipped,
  };
}

/** המסמכים מחשבשבת דרך סוכן הדוחות (hash-query "docs", קבוצת notes), בהמתנה לתשובה */
export function hashDocsSource(plantId: string, userId: string): DocsSource {
  return async ({ from, to }) => {
    const s = await import("@/lib/mes/hash-query.server");
    const { parseHashParams, shapeHashAnswer } = await import("@/lib/mes/rules/hash-query");
    const params = parseHashParams("docs", { group: "notes", from, to, key: "" });
    const id = await s.enqueueHashQuery(plantId, userId, params, { all: true });
    const { answer } = await s.awaitHashAnswer(id, userId, await s.answerWaitMs(plantId));
    if (!answer) throw new MesError("חשבשבת לא ענתה בזמן: סוכן הדוחות (hash-query) לא ענה. מנסים שוב בעוד דקה");
    if (!answer.ok) throw new MesError(`חשבשבת: ${answer.error}`);
    const shaped = shapeHashAnswer(params, answer.data, israelYmd()) as { docs: { id: number; type: number; number: number; accountKey: string; date: string; cancelled: boolean }[] };
    return shaped.docs.map((d) => ({ id: d.id, type: d.type, number: d.number, accountKey: d.accountKey, date: d.date, cancelled: d.cancelled }));
  };
}
