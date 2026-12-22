/**
 * מסך העבודה של תעודות משלוח: חיפוש, פירוט, ביטול עם החזרת מלאי, הערת פנים, לוג וייצוא.
 *
 * • searchDeliveries: חיפוש חופשי + מסננים + מיון + עימוד. אותם מסננים בייצוא (exportDeliveries).
 * • getDeliveryDesk: הפירוט למגירה: שורות מול הכמות שהוזמנה, תנועות המלאי של התעודה, זמינות עכשיו, היסטוריה.
 * • previewCancel / cancelDeliveries: ביטול של תעודה אחת או כמה. קודם בדיקה לכל תעודה עם הסיבה המדויקת
 *   אם אי אפשר. אם אחת נחסמת, אף אחת לא מבוטלת. הביטול עצמו הוא פקודת SQL אחת (סטטוס + תנועות החזרה + לוג),
 *   כך שכישלון באמצע לא משאיר כלום חצי-עשוי.
 * • setDeliveryNote: הערת פנים (לא מודפסת ללקוח), נרשמת בלוג.
 * • logDeliveryEvent / logDeliveryPrint: שורה ביומן הפעולות של התעודה.
 *
 * כלל הביטול: טיוטה או תעודה שהונפקה ועוד לא נקלטה עליה תעודה חתומה. אחרי חתימה הסחורה אצל הלקוח,
 * והחזרה נרשמת בתעודה חדשה, כמו שתנועת 'shipped' של הפקע לא ניתנת לביטול.
 *
 * לא עושה: לא יוצר ולא מנפיק תעודה (delivery.ts) ולא מחשב מלאי בעצמו (stock.ts).
 */
import { noteLineDetails, type DeliveryLang } from "@/lib/mes/rules/delivery-pack";
import { auxOnNotes } from "./aux-items";
import { parseSpec } from "@/lib/mes/catalog";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { DELIVERY_STATUSES, docDateProblem, docLabel, heDate, heDay, STATUS_LABEL, type DeliveryStatus, NOTE_VIEWS, VIEW_SQL, noteView, type NoteView } from "@/lib/mes/rules/delivery-status";
import { MesError, num, obj, requireManager, requireMember, settle, str, type Member, requireRole } from "./core";
import type { Result } from "./core";
import { stockByOrder } from "./stock";
import { likePattern } from "@/lib/mes/rules/text";
import { canScanPallets, hasRole } from "@/lib/mes/rules/roles";

/** היום לפי שעון ישראל של מסד הנתונים (YYYY-MM-DD) — אותו שעון לכל השרתים */
export async function todayInIsrael(): Promise<string> {
  const sql = await getSql();
  const rows = await sql<{ d: string }>`select (now() at time zone 'Asia/Jerusalem')::date::text as d`;
  return rows[0]!.d;
}

/* ───────────── לוג פעולות ───────────── */

export async function logDeliveryEvent(plantId: string, deliveryId: string, action: string, detail: string, userName: string, tx?: Sql) {
  const sql = tx ?? (await getSql());
  await sql`
    insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${plantId}, ${deliveryId}, ${action}, ${detail.slice(0, 500)}, ${userName})
  `;
}

/* ───────────── חיפוש ───────────── */

export type DeliveryFilters = {
  q: string;
  from: string;
  to: string;
  status: NoteView[];
  customer: string;
  item: string;
  order: string;
  user: string;
  over: boolean;
  minQty: number;
  maxQty: number;
  sort: "date" | "no" | "customer" | "status";
  dir: "asc" | "desc";
  page: number;
  /**
   * חתומות (בעלים 11.11: "כל מה שנחתם עובר לארכיון חתומות"): "no" — רק בלי תעודה חתומה מהלקוח (הרשימה הרגילה במסך),
   * "yes" — ארכיון החתומות, "" — הכל
   */
  signed: "" | "no" | "yes";
};

export type DeliveryRow = {
  id: string;
  docNo: string;
  customer: string;
  status: DeliveryStatus;
  /** מה שמוצג ומסונן (rules/delivery-status noteView) */
  view: NoteView;
  /** טיוטה שבוטלה לפני שהונפקה */
  cancelledDraft: boolean;
  createdAt: string;
  /** תאריך המסמך (YYYY-MM-DD) */
  docDate: string;
  createdBy: string;
  lines: number;
  qty: number;
  orders: string;
  jobs: string;
  over: boolean;
  hasPod: boolean;
  cancelReason: string;
  internalNote: string;
  /** טיוטה שנבנית עכשיו בסריקת משטחים — שם המחסנאי ("" = לא) */
  scanning: string;
};

export type DeliverySearch = {
  rows: DeliveryRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: Record<NoteView, number>;
  /** כמה לא חתומות וכמה בארכיון החתומות, לפי שאר המסננים — כך חיפוש של תעודה חתומה מראה שהיא בארכיון */
  /** all: כל התעודות לפי שאר המסננים — גם מבוטלות, שלא נספרות ב"לא חתומות" (בעלים 16.11) */
  signedCounts: { no: number; yes: number; all: number };
};

export const PAGE_SIZE = 50;

const isDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

export function parseFilters(input: unknown): DeliveryFilters {
  const o = obj(input);
  const status = (Array.isArray(o.status) ? o.status : str(o.status, 80).split(","))
    .map((v) => String(v).trim())
    .filter((v): v is NoteView => (NOTE_VIEWS as string[]).includes(v));
  const sort = str(o.sort, 10);
  return {
    q: str(o.q, 80),
    from: isDate(str(o.from, 10)) ? str(o.from, 10) : "",
    to: isDate(str(o.to, 10)) ? str(o.to, 10) : "",
    status: [...new Set(status)],
    customer: str(o.customer, 120),
    item: str(o.item, 80),
    order: str(o.order, 80),
    user: str(o.user, 120),
    over: o.over === true || o.over === "1",
    minQty: Math.max(0, num(o.minQty)),
    maxQty: Math.max(0, num(o.maxQty)),
    sort: sort === "no" || sort === "customer" || sort === "status" ? sort : "date",
    dir: str(o.dir, 4) === "asc" ? "asc" : "desc",
    page: Math.max(1, Math.floor(num(o.page, 1))),
    signed: o.signed === "no" || o.signed === "yes" ? o.signed : "",
  };
}

/** הטקסט כמו שהוקלד, ואם יש בו לוכסן — גם בסדר ההפוך של החלקים */
export function searchVariants(q: string): string[] {
  const text = q.trim();
  const parts = text.split("/").map((p) => p.trim());
  const flipped = parts.length > 1 ? [...parts].reverse().join("/") : "";
  return flipped && flipped !== text ? [text, flipped] : [text];
}

const like = likePattern;

/** תנאי ה־where לפי המסננים. withStatus / withSigned = false: לספירה לפי סטטוס / לפי חתומות (התגיות שמעל הטבלה). */
function whereOf(plantId: string, f: DeliveryFilters, withStatus = true, withSigned = true): { clause: string; params: unknown[] } {
  const params: unknown[] = [plantId];
  // חיוב חומר עזר בלי תעודה (kind = 'charge') הוא מסמך לחשבשבת בלבד: לא ברשימות התעודות
  const parts = ["d.plant_id = $1", "d.kind = 'note'"];
  const add = (sqlPart: (n: string) => string, value: unknown) => {
    params.push(value);
    parts.push(sqlPart(`$${params.length}`));
  };
  // שורה בתעודה (מק״ט, תיאור, הזמנה, פקע) — דרך exists, כדי שתעודה תופיע פעם אחת
  const lineMatch = (cond: string) =>
    `exists (select 1 from delivery_lines l left join orders o on o.id = l.order_id where l.delivery_id = d.id and (${cond}))`;
  if (f.q) {
    // מספר עם לוכסן מוצג במסך בעברית הפוך (26/M00001 נראה M00001/26), ולכן מחפשים את שני הסדרים
    const anyOf = (col: string, n: string) => `${col} ilike any (select jsonb_array_elements_text(${n}::jsonb))`;
    add(
      (n) =>
        `(${anyOf("d.doc_no", n)} or ${anyOf("d.customer", n)} or ${lineMatch(
          ["l.item_code", "l.description", "l.order_no", "l.job_no", "coalesce(o.order_code, '')"].map((col) => anyOf(col, n)).join(" or "),
        )})`,
      JSON.stringify(searchVariants(f.q).map(like)),
    );
  }
  if (f.from) add((n) => `d.doc_date >= ${n}::date`, f.from);
  if (f.to) add((n) => `d.doc_date <= ${n}::date`, f.to);
  if (withStatus && f.status.length) add((n) => `${VIEW_SQL} in (select jsonb_array_elements_text(${n}::jsonb))`, JSON.stringify(f.status));
  // לא חתומות: מה שעוד מחכה לחתימה — לא מבוטלת (גם טיוטה שבוטלה) (בעלים 16.11)
  if (withSigned && f.signed) parts.push(f.signed === "yes" ? SIGNED_SQL : `not ${SIGNED_SQL} and d.status <> 'cancelled'`);
  if (f.customer) add((n) => `d.customer = ${n}`, f.customer);
  if (f.item) add((n) => lineMatch(`l.item_code ilike ${n} or l.description ilike ${n}`), like(f.item));
  if (f.order) {
    const anyOf = (col: string, n: string) => `${col} ilike any (select jsonb_array_elements_text(${n}::jsonb))`;
    add((n) => lineMatch(["l.order_no", "l.job_no", "coalesce(o.order_code, '')"].map((col) => anyOf(col, n)).join(" or ")), JSON.stringify(searchVariants(f.order).map(like)));
  }
  if (f.user) add((n) => `d.created_by_name = ${n}`, f.user);
  if (f.over) parts.push(lineMatch("l.qty > o.qty_ordered"));
  if (f.minQty > 0) add((n) => `(select coalesce(sum(l.qty), 0) from delivery_lines l where l.delivery_id = d.id) >= ${n}`, f.minQty);
  if (f.maxQty > 0) add((n) => `(select coalesce(sum(l.qty), 0) from delivery_lines l where l.delivery_id = d.id) <= ${n}`, f.maxQty);
  return { clause: parts.join(" and "), params };
}

/**
 * חתומה = יש עותק חתום, או שהיא במצב "נחתמה" (shipped) גם בלי קובץ — סומן נמסר / H מחשבשבת (בעלים 7.12:
 * "סומנו כנחתמו, אך בסינון לא חתומות הן מופיעות"). אותו כלל לרשימה ולספירה
 */
const SIGNED_SQL = "(d.pod_name <> '' or d.status = 'shipped')";

const ORDER_BY: Record<DeliveryFilters["sort"], string> = {
  date: "d.doc_date",
  no: "d.doc_no",
  customer: "d.customer",
  status: "case d.status when 'draft' then 1 when 'issued' then 2 when 'shipped' then 3 else 4 end",
};

type RawRow = {
  id: string;
  doc_no: string;
  customer: string;
  status: string;
  view: string;
  issued_at: string | null;
  created_at: string;
  doc_date: string;
  created_by_name: string;
  lines: number;
  qty: number;
  orders: string | null;
  jobs: string | null;
  over: boolean;
  has_pod: boolean;
  cancel_reason: string;
  internal_note: string;
  scanning: string | null;
  total: number;
};

async function runSearch(plantId: string, f: DeliveryFilters, limit: number, offset: number): Promise<RawRow[]> {
  const sql = await getSql();
  const { clause, params } = whereOf(plantId, f);
  const order = `${ORDER_BY[f.sort]} ${f.dir}, d.created_at desc, d.doc_no desc`;
  return sql.query<RawRow>(
    `
    select d.id, d.doc_no, d.customer, d.status, ${VIEW_SQL} as view, d.issued_at::text as issued_at, d.created_at::text as created_at, d.doc_date::text as doc_date, d.created_by_name,
           (select count(*) from delivery_lines l where l.delivery_id = d.id)::int as lines,
           (select coalesce(sum(l.qty), 0) from delivery_lines l where l.delivery_id = d.id)::int as qty,
           (select string_agg(distinct coalesce(nullif(o.order_code, ''), l.order_no), ', ')
              from delivery_lines l left join orders o on o.id = l.order_id where l.delivery_id = d.id) as orders,
           (select string_agg(distinct l.job_no, ', ') from delivery_lines l where l.delivery_id = d.id) as jobs,
           exists (select 1 from delivery_lines l join orders o on o.id = l.order_id
                   where l.delivery_id = d.id and l.qty > o.qty_ordered) as over,
           d.pod_name <> '' as has_pod, d.cancel_reason, d.internal_note,
           (select s.user_name from ship_scans s where s.delivery_id = d.id limit 1) as scanning,
           count(*) over () as total
    from deliveries d
    where ${clause}
    order by ${order}
    limit ${Math.floor(limit)} offset ${Math.floor(offset)}
    `,
    params,
  );
}

function toRow(row: RawRow): DeliveryRow {
  return {
    id: row.id,
    docNo: row.doc_no,
    customer: row.customer,
    status: (DELIVERY_STATUSES as string[]).includes(row.status) ? (row.status as DeliveryStatus) : "draft",
    view: (NOTE_VIEWS as string[]).includes(row.view) ? (row.view as NoteView) : "draft",
    cancelledDraft: row.status === "cancelled" && !row.issued_at,
    createdAt: row.created_at,
    docDate: row.doc_date,
    createdBy: row.created_by_name ?? "",
    lines: Number(row.lines) || 0,
    qty: Number(row.qty) || 0,
    orders: row.orders ?? "",
    jobs: row.jobs ?? "",
    over: Boolean(row.over),
    hasPod: Boolean(row.has_pod),
    cancelReason: row.cancel_reason ?? "",
    internalNote: row.internal_note ?? "",
    scanning: row.scanning ?? "",
  };
}

export const searchDeliveries = createServerFn({ method: "GET" })
  .validator(parseFilters)
  .middleware([authMiddleware])
  .handler(async ({ data: f, context }): Promise<Result<DeliverySearch>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const rows = await runSearch(member.plantId, f, PAGE_SIZE, (f.page - 1) * PAGE_SIZE);
      const sql = await getSql();
      const { clause, params } = whereOf(member.plantId, f, false);
      const grouped = await sql.query<{ status: string; n: number }>(
        `select ${VIEW_SQL} as status, count(*)::int as n from deliveries d where ${clause} group by 1`,
        params,
      );
      const counts = { draft: 0, issued: 0, mailed: 0, shipped: 0, cancelled: 0 } as Record<NoteView, number>;
      for (const g of grouped) if (g.status in counts) counts[g.status as NoteView] = Number(g.n);
      const bySigned = whereOf(member.plantId, f, true, false);
      const signed = await sql.query<{ yes: number; n: number }>(
        `select ${SIGNED_SQL} as yes, (not ${SIGNED_SQL} and d.status = 'cancelled') as off, count(*)::int as n from deliveries d where ${bySigned.clause} group by 1, 2`,
        bySigned.params,
      );
      const signedCounts = { no: 0, yes: 0, all: 0 };
      for (const g of signed as unknown as { yes: boolean; off: boolean; n: number }[]) {
        signedCounts.all += Number(g.n);
        if (g.yes) signedCounts.yes += Number(g.n);
        else if (!g.off) signedCounts.no += Number(g.n);
      }
      return { rows: rows.map(toRow), total: Number(rows[0]?.total ?? 0), page: f.page, pageSize: PAGE_SIZE, counts, signedCounts };
    });
  });

/** לקוחות ומשתמשים שהופיעו בתעודות, לרשימות הבחירה במסננים */
export const deliveryFacets = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ customers: string[]; users: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const customers = await sql<{ v: string }>`
        select distinct customer as v from deliveries where plant_id = ${member.plantId} and kind = 'note' order by 1
      `;
      const users = await sql<{ v: string }>`
        select distinct created_by_name as v from deliveries where plant_id = ${member.plantId} and kind = 'note' and created_by_name <> '' order by 1
      `;
      return { customers: customers.map((r) => r.v), users: users.map((r) => r.v) };
    });
  });

/* ───────────── ייצוא ───────────── */

export type DeliveryExportLine = {
  docNo: string;
  date: string;
  status: string;
  customer: string;
  orderCode: string;
  orderNo: string;
  jobNo: string;
  itemCode: string;
  description: string;
  ordered: number;
  qty: number;
  createdBy: string;
  cancelReason: string;
};

/** כל השורות של התעודות שעונות למסננים (עד 5,000 תעודות), שורה לכל פריט. */
export const exportDeliveries = createServerFn({ method: "GET" })
  .validator(parseFilters)
  .middleware([authMiddleware])
  .handler(async ({ data: f, context }): Promise<Result<DeliveryExportLine[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const docs = await runSearch(member.plantId, f, 5000, 0);
      if (docs.length === 0) return [];
      const sql = await getSql();
      const lines = await sql<{
        delivery_id: string;
        item_code: string;
        description: string;
        qty: number;
        order_no: string;
        job_no: string;
        order_code: string | null;
        qty_ordered: number | null;
      }>`
        select l.delivery_id, l.item_code, l.description, l.qty, l.order_no, l.job_no, o.order_code, o.qty_ordered
        from delivery_lines l
        join deliveries d on d.id = l.delivery_id and d.plant_id = ${member.plantId}
        left join orders o on o.id = l.order_id and o.plant_id = ${member.plantId}
        where l.delivery_id in (select jsonb_array_elements_text(${JSON.stringify(docs.map((d) => d.id))}::jsonb))
        order by l.job_no
      `;
      const byDoc = new Map<string, typeof lines>();
      for (const line of lines) byDoc.set(line.delivery_id, [...(byDoc.get(line.delivery_id) ?? []), line]);
      return docs.flatMap((doc) =>
        (byDoc.get(doc.id) ?? []).map((line) => ({
          docNo: docLabel(doc.doc_no),
          date: heDay(doc.doc_date),
          status: STATUS_LABEL[(doc.status as DeliveryStatus) in STATUS_LABEL ? (doc.status as DeliveryStatus) : "draft"],
          customer: doc.customer,
          orderCode: line.order_code ?? "",
          orderNo: line.order_no,
          jobNo: line.job_no,
          itemCode: line.item_code,
          description: line.description,
          ordered: Number(line.qty_ordered ?? 0),
          qty: Number(line.qty),
          createdBy: doc.created_by_name ?? "",
          cancelReason: doc.cancel_reason ?? "",
        })),
      );
    });
  });

/* ───────────── פירוט למגירה ───────────── */

export type DeskLine = {
  id: string;
  orderId: string;
  itemCode: string;
  description: string;
  details: string;
  orderNo: string;
  orderCode: string;
  jobNo: string;
  ordered: number;
  qty: number;
  /** כמה זמין עכשיו במחסן להזמנה הזו (מוכן פחות מה שנופק בכל התעודות) */
  availableNow: number;
  /**
   * המשטחים שיצאו בשורה הזו (delivery_pallets; בעלים 17.11, M00152/26: "איך אני יודע עבור איזה מספר משטח התעודה הזאת?"):
   * התת־פקע, ומספר שלט המשלוח שעל המשטח (ship_no, "שילוט משטח 4"). בתעודה מהמשרד — מה שנקשר בהנפקה, הוותיק קודם
   */
  pallets: { woNo: string; shipNo: number | null; qty: number }[];
};

export type DeskMove = { id: string; kind: "issue" | "return"; jobNo: string; itemCode: string; qty: number; at: string; by: string };
export type DeskEvent = { id: string; action: string; detail: string; by: string; at: string };

export type DeliveryDesk = {
  id: string;
  docNo: string;
  lang: DeliveryLang;
  status: DeliveryStatus;
  customer: string;
  shipAddress: string;
  shipNote: string;
  contact: string;
  phone: string;
  createdAt: string;
  createdBy: string;
  docDate: string;
  docDateChangedBy: string;
  docDateChangedAt: string;
  /** אם אי אפשר לשנות את תאריך המסמך: הסיבה. ריק = אפשר */
  dateBlock: string;
  issuedAt: string;
  issuedBy: string;
  /** מה שמוצג (rules/delivery-status noteView) */
  view: NoteView;
  shippedAt: string;
  shippedBy: string;
  cancelledAt: string;
  cancelledBy: string;
  cancelReason: string;
  internalNote: string;
  podName: string;
  hasHash: boolean;
  lines: DeskLine[];
  moves: DeskMove[];
  events: DeskEvent[];
  /** אם אי אפשר לבטל: הסיבה המדויקת. ריק = אפשר */
  cancelBlock: string;
  /** חומר עזר שחויב בחשבשבת על התעודה הזו (לא מודפס) */
  auxCharges: { itemCode: string; description: string; qty: number; price: string }[];
};

/** כמה אפשר להנפיק עכשיו לכל הזמנה (stock.ts): אותו מספר שההנפקה בודקת */
async function availableByOrder(plantId: string, orderIds: string[]): Promise<Map<string, number>> {
  const stock = await stockByOrder(plantId, orderIds);
  return new Map([...stock].map(([id, s]) => [id, s.limit]));
}

export const getDeliveryDesk = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<DeliveryDesk>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const docs = await sql<{
        id: string;
        doc_no: string;
        status: string;
        customer: string;
        ship_address: string;
        ship_note: string;
        created_at: string;
        created_by_name: string;
        issued_at: string | null;
        issued_by_name: string;
        shipped_at: string | null;
        shipped_by_name: string;
        cancelled_at: string | null;
        cancelled_by_name: string;
        cancel_reason: string;
        internal_note: string;
        pod_name: string;
        has_hash: boolean;
        doc_date: string;
        doc_date_changed_by_name: string;
        doc_date_changed_at: string | null;
        lang: string;
        ship_contact: string;
        ship_phone: string;
      }>`
        select id, doc_no, status, customer, lang, ship_address, ship_note, ship_contact, ship_phone, created_at::text as created_at, created_by_name,
               doc_date::text as doc_date, doc_date_changed_by_name, doc_date_changed_at::text as doc_date_changed_at,
               issued_at::text as issued_at, issued_by_name, shipped_at::text as shipped_at, shipped_by_name,
               cancelled_at::text as cancelled_at, cancelled_by_name, cancel_reason, internal_note, pod_name,
               hash_doc <> '' as has_hash
        from deliveries where id = ${id} and plant_id = ${member.plantId}
      `;
      const doc = docs[0];
      if (!doc) throw new MesError("תעודת המשלוח לא נמצאה");
      // "נשלחת" במייל האוטומטי שלא הסתיימה תוך 10 דקות: כשל, לא "נשלחה" (audit 10.12 #11)
      await (await import("@/lib/mes/api/note-auto-mail.server")).settleStaleAutoMail(sql, member.plantId, [doc.id]);
      const lines = await sql<{
        id: string;
        order_id: string;
        item_code: string;
        description: string;
        qty: number;
        order_no: string;
        job_no: string;
        details: string | null;
        lot: string | null;
        order_code: string | null;
        qty_ordered: number | null;
      }>`
        select l.id, l.order_id, l.item_code, l.description, l.qty, l.order_no, l.job_no, o.details, coalesce(nullif(l.details, ''), o.lot) as lot, o.order_code, o.qty_ordered
        from delivery_lines l left join orders o on o.id = l.order_id
        where l.delivery_id = ${doc.id}
        order by l.job_no
      `;
      const moves = await sql<{ id: string; kind: string; job_no: string; item_code: string; qty: number; created_at: string; created_by_name: string }>`
        select id, kind, job_no, item_code, qty, created_at::text as created_at, created_by_name
        from delivery_stock_moves where delivery_id = ${doc.id}
        order by created_at, kind
      `;
      const events = await sql<{ id: string; action: string; detail: string; user_name: string; created_at: string }>`
        select id, action, detail, user_name, created_at::text as created_at
        from delivery_events where delivery_id = ${doc.id}
        order by created_at
      `;
      const cards = await sql<{ contact: string; phone: string }>`
        select contact, phone from customers where plant_id = ${member.plantId} and name = ${doc.customer} limit 1
      `;
      const available = await availableByOrder(member.plantId, [...new Set(lines.map((l) => l.order_id))]);
      const pallets = await sql<{ order_id: string; wo_no: string; ship_no: number | null; qty: number }>`
        select dp.order_id, coalesce(w.wo_no, dp.wo_no) as wo_no, dp.qty,
               (select p.ship_no from pallets p where p.dest_wo_id = dp.wo_id and p.plant_id = dp.plant_id and p.ship_no is not null order by p.created_at desc limit 1) as ship_no
        from delivery_pallets dp left join work_orders w on w.id = dp.wo_id
        where dp.delivery_id = ${doc.id} and dp.plant_id = ${member.plantId}
        order by coalesce(w.created_at, now()), dp.wo_no
      `;
      const charges = await auxOnNotes(sql, member.plantId, [doc.id]);
      const status = (DELIVERY_STATUSES as string[]).includes(doc.status) ? (doc.status as DeliveryStatus) : "draft";
      const check = await checkCancel(member.plantId, [doc.id]);
      return {
        id: doc.id,
        docNo: doc.doc_no,
        lang: doc.lang === "en" ? "en" : "he",
        status,
        customer: doc.customer,
        shipAddress: doc.ship_address,
        shipNote: doc.ship_note,
        // מקום האספקה שבתעודה קודם לכרטיס, כמו בתעודה עצמה
        contact: doc.ship_contact || (cards[0]?.contact ?? ""),
        phone: doc.ship_phone || (cards[0]?.phone ?? ""),
        createdAt: doc.created_at,
        createdBy: doc.created_by_name,
        docDate: doc.doc_date,
        docDateChangedBy: doc.doc_date_changed_by_name ?? "",
        docDateChangedAt: doc.doc_date_changed_at ?? "",
        dateBlock: dateBlockOf(doc.status, doc.doc_date),
        issuedAt: doc.issued_at ?? "",
        issuedBy: doc.issued_by_name,
        view: noteView(doc.status, doc.issued_at, events.some((e) => e.action === "mail")),
        shippedAt: doc.shipped_at ?? "",
        shippedBy: doc.shipped_by_name,
        cancelledAt: doc.cancelled_at ?? "",
        cancelledBy: doc.cancelled_by_name,
        cancelReason: doc.cancel_reason,
        internalNote: doc.internal_note,
        podName: doc.pod_name,
        hasHash: Boolean(doc.has_hash),
        lines: lines.map((l) => ({
          id: l.id,
          orderId: l.order_id,
          itemCode: l.item_code,
          description: l.description,
          details: noteLineDetails(l.lot),
          orderNo: l.order_no,
          orderCode: l.order_code ?? "",
          jobNo: l.job_no,
          ordered: Number(l.qty_ordered ?? 0),
          qty: Number(l.qty),
          availableNow: available.get(l.order_id) ?? 0,
          pallets: pallets
            .filter((p) => p.order_id === l.order_id)
            .map((p) => ({ woNo: p.wo_no, shipNo: p.ship_no == null ? null : Number(p.ship_no), qty: Number(p.qty) })),
        })),
        moves: moves.map((m) => ({
          id: m.id,
          kind: m.kind === "return" ? "return" : "issue",
          jobNo: m.job_no,
          itemCode: m.item_code,
          qty: Number(m.qty),
          at: m.created_at,
          by: m.created_by_name,
        })),
        events: events.map((e) => ({ id: e.id, action: e.action, detail: e.detail, by: e.user_name, at: e.created_at })),
        cancelBlock: check.blocked[0]?.reason ?? "",
        // חומר עזר שחויב בחשבשבת על התעודה הזו. לא מודפס, ולכן רק כאן רואים אותו
        auxCharges: charges.map((c) => ({ itemCode: c.itemCode, description: c.description, qty: c.qty, price: parseSpec(c.spec).unitPrice })),
      };
    });
  });

/* ───────────── ביטול ───────────── */

export type CancelPreviewDoc = {
  id: string;
  /** note — תעודה; charge — חיוב חומר עזר בלי תעודה */
  kind: string;
  docNo: string;
  customer: string;
  status: DeliveryStatus;
  lines: number;
  /** מה יחזור למחסן, לפי פקע */
  returns: { jobNo: string; itemCode: string; qty: number }[];
  returnQty: number;
  /** קובץ חשבשבת כבר נבנה: אם נקלט שם, צריך מסמך ביטול גם בחשבשבת */
  hasHash: boolean;
  /** חומר עזר שחויב על התעודה: הביטול מחזיר אותו להמתנה, והתעודה הבאה תחייב אותו */
  aux: string[];
};

export type CancelPreview = { docs: CancelPreviewDoc[]; blocked: { id: string; docNo: string; reason: string }[] };

/** בודק כל תעודה ומחזיר מה יחזור למחסן, או בדיוק למה אי אפשר לבטל. */
async function checkCancel(plantId: string, ids: string[]): Promise<CancelPreview> {
  const sql = await getSql();
  const rows = await sql<{
    id: string;
    doc_no: string;
    customer: string;
    status: string;
    pod_name: string;
    shipped_at: string | null;
    cancelled_at: string | null;
    cancelled_by_name: string;
    has_hash: boolean;
    kind: string;
    hash_status: string;
    lines: number;
  }>`
    select d.id, d.doc_no, d.customer, d.status, d.pod_name, d.shipped_at::text as shipped_at,
           d.cancelled_at::text as cancelled_at, d.cancelled_by_name, d.hash_doc <> '' as has_hash, d.kind, d.hash_status,
           (select count(*) from delivery_lines l where l.delivery_id = d.id)::int as lines
    from deliveries d
    where d.plant_id = ${plantId} and d.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
  const moves = await sql<{ id: string; delivery_id: string; job_no: string; item_code: string; qty: number; returned: boolean }>`
    select m.id, m.delivery_id, m.job_no, m.item_code, m.qty,
           exists (select 1 from delivery_stock_moves r where r.reverses_id = m.id) as returned
    from delivery_stock_moves m
    where m.plant_id = ${plantId} and m.kind = 'issue'
      and m.delivery_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
  const auxRows = await auxOnNotes(sql, plantId, ids);
  const preview: CancelPreview = { docs: [], blocked: [] };
  for (const id of ids) {
    const doc = rows.find((r) => r.id === id);
    if (!doc) {
      preview.blocked.push({ id, docNo: "", reason: "תעודת המשלוח לא נמצאה" });
      continue;
    }
    const block = (reason: string) => preview.blocked.push({ id, docNo: docLabel(doc.doc_no), reason });
    const own = moves.filter((m) => m.delivery_id === id);
    if (doc.status === "cancelled") {
      block(`תעודה ${docLabel(doc.doc_no)} כבר בוטלה ב־${heDate(doc.cancelled_at ?? "")}${doc.cancelled_by_name ? ` ע״י ${doc.cancelled_by_name}` : ""}`);
    } else if (doc.status === "shipped") {
      block(
        `לא ניתן לבטל — תעודה ${docLabel(doc.doc_no)} סומנה כנשלחה ב־${heDate(doc.shipped_at ?? "")} והפקעות שלה נסגרו. סחורה שחוזרת מהלקוח נרשמת בתעודה חדשה.`,
      );
    } else if (doc.pod_name) {
      block(`לא ניתן לבטל — לתעודה ${docLabel(doc.doc_no)} כבר נקלטה תעודה חתומה מהלקוח (${doc.pod_name}). הסחורה אצל הלקוח; החזרה נרשמת בתעודה חדשה.`);
    } else if (doc.hash_status === "sent") {
      // הקובץ כבר אצל חשבשבת ואין דרך להחזיר אותו: ביטול כאן היה משחרר את המבלט לתעודה הבאה, והוא היה מחויב פעמיים
      block(`לא ניתן לבטל עכשיו — הקובץ של ${doc.kind === "charge" ? "החיוב" : "התעודה"} ${docLabel(doc.doc_no)} כבר בדרך לחשבשבת, והוא ייקלט גם אם מבטלים כאן. כשכתוב "נקלטה" בלשונית חשבשבת, מבטלים כאן ומפיקים בחשבשבת מסמך ביטול. אם הקובץ אבד: "החזרה לממתינות" באותה לשונית.`);
    } else if (doc.status !== "draft" && doc.status !== "issued") {
      block(`לא ניתן לבטל — לתעודה ${docLabel(doc.doc_no)} סטטוס לא מוכר (${doc.status})`);
    } else if (own.some((m) => m.returned)) {
      block(`לא ניתן לבטל — חלק מהכמות בתעודה ${docLabel(doc.doc_no)} כבר הוחזר למחסן. פנו לתמיכה לפני ביטול.`);
    } else if (own.length === 0 && doc.lines > 0 && doc.status !== "draft") {
      block(`לא ניתן לבטל — לתעודה ${docLabel(doc.doc_no)} אין תנועות ניפוק במלאי, ולכן אין מה להחזיר בדיוק. פנו לתמיכה.`);
    } else {
      const byJob = new Map<string, { jobNo: string; itemCode: string; qty: number }>();
      for (const m of own) {
        const key = `${m.job_no}|${m.item_code}`;
        const cur = byJob.get(key) ?? { jobNo: m.job_no, itemCode: m.item_code, qty: 0 };
        cur.qty += Number(m.qty);
        byJob.set(key, cur);
      }
      const returns = [...byJob.values()];
      preview.docs.push({
        id,
        kind: doc.kind,
        docNo: docLabel(doc.doc_no),
        customer: doc.customer,
        status: doc.status as DeliveryStatus,
        lines: Number(doc.lines),
        returns,
        returnQty: returns.reduce((sum, r) => sum + r.qty, 0),
        hasHash: Boolean(doc.has_hash),
        aux: auxRows.filter((a) => a.deliveryId === id).map((a) => a.itemCode),
      });
    }
  }
  return preview;
}

function cleanIds(input: unknown): string[] {
  const o = obj(input);
  const raw = Array.isArray(o.ids) ? o.ids : o.id ? [o.id] : [];
  return [...new Set(raw.map((v) => str(v, 80)).filter(Boolean))].slice(0, 100);
}

/** מה יקרה בביטול (לדיאלוג האישור). לא משנה כלום. */
export const previewCancel = createServerFn({ method: "GET" })
  .validator((input: unknown) => cleanIds(input))
  .middleware([authMiddleware])
  .handler(async ({ data: ids, context }): Promise<Result<CancelPreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      if (ids.length === 0) throw new MesError("לא נבחרו תעודות");
      return checkCancel(member.plantId, ids);
    });
  });

/**
 * ביטול: הכל או כלום. כל תעודה נבדקת קודם; אם אחת חסומה, נזרקת הסיבה ולא מבוטלת אף אחת.
 * אחר כך פקודה אחת: עדכון סטטוס + תנועת החזרה לכל תנועת ניפוק (אותה הזמנה ואותה פקע) + לוג.
 * התנאי בפקודה עצמה מוודא שוב שכל התעודות עדיין ניתנות לביטול, כך ששינוי במקביל לא יגרום לביטול חלקי.
 */
export async function cancelDeliveriesCore(member: Member, ids: string[], reason: string): Promise<{ docs: number; returned: number }> {
  const why = reason.trim();
  const list = [...new Set(ids.filter(Boolean))];
  if (list.length === 0) throw new MesError("לא נבחרו תעודות");
  const check = await checkCancel(member.plantId, list);
  // טיוטה לא הוציאה כלום מהמחסן ולא נרשמה כפעולה — ביטול שלה בלי סיבה. סיבה רק כשיש תעודה שהונפקה
  if (check.docs.some((d) => d.status !== "draft") && why.length < 3) throw new MesError("חובה לכתוב סיבת ביטול לתעודה שהונפקה");
  if (check.blocked.length) {
    const reasons = check.blocked.map((b) => b.reason).join(" · ");
    throw new MesError(list.length > 1 ? `לא בוטלה אף תעודה. ${reasons}` : reasons);
  }
  const sql = await getSql();
  const idsJson = JSON.stringify(list);
  const rows = await sql<{ docs: number; returned: number }>`
    with target as (
      select d.id, d.status as was from deliveries d
      where d.plant_id = ${member.plantId}
        and d.id in (select jsonb_array_elements_text(${idsJson}::jsonb))
        and d.status in ('draft', 'issued') and d.pod_name = '' and d.hash_status <> 'sent'
    ),
    doc as (
      update deliveries d
      set status = 'cancelled', cancelled_at = now(), cancelled_by_name = ${member.displayName}, cancel_reason = ${why}
      from target t
      where d.id = t.id
        and (select count(*) from target) = ${list.length}
        -- אותו סטטוס שנבדק: טיוטה שהונפקה ברגע הזה (ואולי חייבה חומר עזר) לא מתבטלת בלי ההחזרה למלאי
        and d.status = t.was and d.pod_name = '' and d.hash_status <> 'sent'
      returning d.id
    ),
    ret as (
      insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind, reverses_id, created_by_name)
      select 'rt-' || m.id, m.plant_id, m.delivery_id, m.line_id, m.order_id, m.job_no, m.item_code, -m.qty, 'return', m.id, ${member.displayName}
      from delivery_stock_moves m
      join doc on doc.id = m.delivery_id
      -- טיוטה שלא הונפקה אינה פעולת מלאי (the owner 2.12, M00324/26): אין לה ניפוק, ולכן גם לא החזרה
      join target t on t.id = doc.id and t.was <> 'draft'
      where m.kind = 'issue'
      returning delivery_id, qty
    ),
    aux as (
      update orders o set aux_delivery_id = null
      from doc where o.aux_delivery_id = doc.id
      returning o.aux_delivery_id as was, doc.id as delivery_id, o.item_code
    ),
    ev as (
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      select 'ev-x-' || doc.id, ${member.plantId}, doc.id, 'cancel',
             'בוטלה · סיבה: ' || ${why} || ' · הוחזרו למחסן ' ||
               (select coalesce(sum(-r.qty), 0) from ret r where r.delivery_id = doc.id)::text || ' יח׳' ||
               coalesce((select ' · חומר עזר חזר להמתנה לתעודה הבאה: ' || string_agg(a.item_code, ', ') from aux a where a.delivery_id = doc.id), ''),
             ${member.displayName}
      from doc
      join target t on t.id = doc.id
      where t.was <> 'draft'
      returning id
    )
    select (select count(*) from doc)::int as docs, (select coalesce(sum(-qty), 0) from ret)::int as returned
  `;
  const done = rows[0];
  if (!done || Number(done.docs) !== list.length) {
    throw new MesError("התעודות השתנו בזמן הביטול, ולכן לא בוטלה אף תעודה. רעננו את המסך ונסו שוב.");
  }
  // LOGIX שלב 1 (מתג logix.shadow, כבוי): תביעות התעודות שבוטלו משתחררות בטבלת השריון
  await (await import("@/lib/mes/pallet-reserve.server")).claimPallets(sql, member.plantId, { kind: "cancel", deliveryIds: list }, member.displayName);
  // מחסן סופרמרקט: משיכה שהונפקה עליה התעודה הזו חוזרת לפתוחה
  const calloffs = await import("@/lib/mes/stock-calloff.server");
  await calloffs.reopenCalloffs(sql, member.plantId, list);
  // LOGIX-PARTIAL (30.11): מה שסריקה / בחירת משטח משכה בעצמה לתעודה הזו יוצא מהמשיכה, ומשיכה כזו שנשארה ריקה נמחקת — המשטח חוזר לסופרמרקט
  // ולא נשאר "משוך" בלי תעודה. משיכה של המשרד ומשטחים שהמשרד אסף לא משתנים
  const held = await sql<{ wo_id: string }>`select wo_id from delivery_pallets where plant_id = ${member.plantId} and delivery_id in (select jsonb_array_elements_text(${idsJson}::jsonb))`;
  // טיוטת סריקה שבוטלה במשרד (the owner 2.12, M00324/26: "טיוטה מבוטלת — לא מוצא את המשטח בממתין למשלוח"): הסריקה נסגרת כאן, באותה פעולה.
  // עד עכשיו היא נסגרה רק כשהמחסנאי פתח שוב את הטיוטות שלו (loadDraft), ועד אז המשטח נשאר "בטיוטה פתוחה" — לא פנוי לבחירה בתעודה,
  // לא ברשימת ההעמסה ולא לסריקה של מחסנאי אחר. המשטח חוזר בדיוק למקום שהיה בו: ממתין למשלוח, על הפקע שלו. בלי תנועת מלאי ובלי חשבשבת
  const scans = await sql<{ wo_id: string }>`
    with s as (
      delete from ship_scans where plant_id = ${member.plantId} and delivery_id in (select jsonb_array_elements_text(${idsJson}::jsonb))
        and delivery_id in (select id from deliveries where status = 'cancelled')
      returning id
    )
    select wo_id from ship_scan_pallets where scan_id in (select id from s)
    union select wo_id from ship_scan_boxes where scan_id in (select id from s)
  `;
  await calloffs.releaseScanPulls(sql, member.plantId, [...held, ...scans].map((h) => h.wo_id));
  return { docs: Number(done.docs), returned: Number(done.returned) };
}

export const cancelDeliveries = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ids: cleanIds(input), reason: str(obj(input).reason, 300) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ docs: number; returned: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      return cancelDeliveriesCore(member, data.ids, data.reason);
    });
  });

/* ───────────── הערת פנים והדפסה ───────────── */

export const setDeliveryNote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), note: str(o.note, 1000) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const rows = await sql<{ id: string }>`
        with ev as (
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          select ${crypto.randomUUID()}, plant_id, id, 'note',
                 ${data.note ? `הערת פנים: ${data.note}` : "הערת הפנים נמחקה"}, ${member.displayName}
          from deliveries where id = ${data.id} and plant_id = ${member.plantId} and internal_note is distinct from ${data.note}
        )
        update deliveries set internal_note = ${data.note}
        where id = ${data.id} and plant_id = ${member.plantId}
        returning id
      `;
      if (!rows[0]) throw new MesError("תעודת המשלוח לא נמצאה");
      return true;
    });
  });

/** רישום הדפסה בלוג (מקור+העתק, C.O.C, או הדפסה מרובה מהרשימה) */
export const logDeliveryPrint = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { ids: cleanIds(input), what: str(o.what, 80) || "תעודת משלוח · מקור + העתק" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // גם מי שסורק משטחים ומפיק תעודה (עובד בממתין למשלוח, מנהל ייצור): אחרת ההדפסה שלו לא נרשמת, והמשרד מדפיס עוד "מקור"
      if (!hasRole(member, "admin") && !canScanPallets(member, member.machines)) requireRole(member, "admin");
      const sql = await getSql();
      await sql`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        select gen_random_uuid()::text, plant_id, id, 'print', ${`הודפסה · ${data.what}`}, ${member.displayName}
        from deliveries
        where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(data.ids)}::jsonb))
      `;
      return true;
    });
  });


/* ───────────── תאריך מסמך ───────────── */

/** למה אי אפשר לשנות את תאריך המסמך (ריק = אפשר) */
function dateBlockOf(status: string, docDate: string): string {
  if (status === "cancelled") return "התעודה מבוטלת. תאריך של תעודה מבוטלת לא משנים";
  if (status !== "draft") {
    return `לא ניתן לשנות תאריך — התעודה כבר הונפקה וקובץ חשבשבת שלה נבנה עם התאריך ${heDay(docDate)}. שינוי עכשיו לא יתאים להנהלת החשבונות`;
  }
  return "";
}

/**
 * תאריך מסמך מוקדם (חודש קודם בלבד) או חזרה להיום. רק בטיוטה: אחרי הנפקה התאריך כבר בקובץ חשבשבת.
 * מספר התעודה לא משתנה. נשמרים מי ומתי, ושורת לוג עם הערך הישן והחדש.
 */
export const setDeliveryDate = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), date: str(o.date, 10) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ docDate: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      const sql = await getSql();
      const rows = await sql<{ status: string; doc_date: string; doc_no: string }>`
        select status, doc_date::text as doc_date, doc_no from deliveries where id = ${data.id} and plant_id = ${member.plantId}
      `;
      const doc = rows[0];
      if (!doc) throw new MesError("תעודת המשלוח לא נמצאה");
      const block = dateBlockOf(doc.status, doc.doc_date);
      if (block) throw new MesError(block);
      const problem = docDateProblem(await todayInIsrael(), data.date);
      if (problem) throw new MesError(problem);
      if (data.date === doc.doc_date) return { docDate: doc.doc_date };
      // פקודה אחת: עדכון + לוג. התנאי על הסטטוס מונע שינוי אם התעודה הונפקה בינתיים
      const done = await sql<{ id: string }>`
        with upd as (
          update deliveries
          set doc_date = ${data.date}::date, doc_date_changed_by_name = ${member.displayName}, doc_date_changed_at = now()
          where id = ${data.id} and plant_id = ${member.plantId} and status = 'draft' and doc_date = ${doc.doc_date}::date
          returning id
        )
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        select ${crypto.randomUUID()}, ${member.plantId}, upd.id, 'date',
               ${`תאריך המסמך שונה: ${heDay(doc.doc_date)} → ${heDay(data.date)}`}, ${member.displayName}
        from upd
        returning delivery_id as id
      `;
      if (!done[0]) throw new MesError("התעודה השתנתה בינתיים (הונפקה או שתאריכה עודכן). רעננו ונסו שוב");
      return { docDate: data.date };
    });
  });
