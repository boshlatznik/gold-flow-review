/**
 * מלאי נייר, קליטת נייר במחסן והזמנת נייר מתוך הפקע (הבעלים 30.11.2026). הכללים: rules/paper.ts.
 *
 * • המלאי: paper_moves בגיליונות (קליטה +, יציאה לפקע −, ספירה = ההפרש). אין מלאי נייר אחר באתר.
 * • הצורך: פקעות פתוחות (טיוטה / מוקפאת / משוחררת) ששלב הנייר שלהן עוד לא הסתיים; בן של קומבינציה ומשטח — הגיליונות אצל האב.
 *   הגיליונות — sheetsToPull של הדף הטכני (ברוטו, כולל הבלאי של מתכנן הגיליונות).
 * • מה שכבר הוזמן: שורות נייר בהזמנות רכש מאושרות של GOLD FLOW, פחות מה שנקלט עליהן.
 * • טיוטות: "עדכון טיוטות" (אדם לוחץ) פותח / מעדכן טיוטה לכל ספק, שורה לכל סוג נייר, מקושרת לפקעות. שום דבר לא נשלח לספק:
 *   האישור והשליחה — במסך ההזמנה כמו היום. הזמנה מאושרת לא משתנה כאן; פקע שבוטלה או השתנתה מסומנת עליה.
 * • יציאה: בסיום שלב הנייר (שקע lib/mes/subcontract-hook.ts) — פעם אחת לפקע, ולא מתחת לאפס.
 */
import type { Sql } from "@/lib/db";
import type { Member } from "@/lib/mes/api/core";
import { MesError, parseCenterTraits } from "@/lib/mes/api/core";
import { parseSpec } from "@/lib/mes/catalog";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { israelYmd } from "@/lib/mes/rules/dates";
import { addWorkdays } from "@/lib/mes/rules/tasks";
import { sheetsToPull } from "@/lib/mes/rules/tech-sheet";
import { seedTraits } from "@/lib/mes/traits";
import { blobReady, saveDataUrl, viewUrl } from "@/lib/mes/files/blob.server";
import {
  checkPaperReceipt,
  fromSheets,
  linkFlags,
  openOf,
  paperKey,
  paperName,
  paperSpec,
  parseSheetSize,
  planPaper,
  supplierOf,
  toSheets,
  unitOf,
  UNIT_TEXT,
  type DraftGroup,
  type JobCover,
  type JobNeed,
  type KeyNeed,
  type LinkFlag,
  type PaperCheck,
  type PaperLineInput,
  type PaperPo,
  type PaperSpec,
  type PaperUnit,
} from "@/modules/purchasing/rules/paper";
import { logOrder } from "@/modules/purchasing/server/orders.server";

const SYSTEM = { id: null, name: "GOLD FLOW" };
const MAX_PHOTO = 4_000_000;
const OPEN_JOB = `w.status in ('draft', 'held', 'released')`;

type JobRow = {
  id: string;
  wo_no: string;
  qty: number | string;
  gross_qty: number | string;
  sheet_ups: number | string | null;
  qty_in_sheets: boolean;
  sheet_cut: number | string | null;
  cut_step_id: string | null;
  per_sheet: number | string;
  due: string | null;
  spec: string;
  center_traits: string | null;
};

/** הנייר של פקע מהמאפיינים שלה (תחנת הנייר, ואם אין — מפרט ההזמנה) */
export function jobPaper(specRaw: string, traitsRaw: string | null): { spec: PaperSpec | null; supplier: string } {
  const spec = parseSpec(specRaw);
  const p = seedTraits(spec, parseCenterTraits(traitsRaw)).paper ?? {};
  const size = parseSheetSize(p.sheetSize) ?? parseSheetSize(p.specialSize) ?? (spec.sheetW && spec.sheetL ? parseSheetSize(`${spec.sheetW}/${spec.sheetL}`) : null);
  return { spec: size ? paperSpec(p.material, p.gsm, size.w, size.l) : null, supplier: supplierOf(p.vendor, p.supplier) };
}

function needOf(r: JobRow): JobNeed {
  const sheetCut = Math.max(1, Number(r.sheet_cut) || 1);
  const sheets = sheetsToPull({
    qty: Number(r.qty) || 0,
    grossQty: Number(r.gross_qty) || 0,
    sheetUps: Number(r.sheet_ups) || 0,
    perSheet: r.cut_step_id ? Number(r.per_sheet) / sheetCut : Number(r.per_sheet),
    qtyInSheets: Boolean(r.qty_in_sheets),
    sheetCut,
    cutStepId: r.cut_step_id,
  });
  const { spec, supplier } = jobPaper(r.spec, r.center_traits);
  return { woId: r.id, woNo: r.wo_no, due: r.due, sheets: Number.isFinite(sheets) ? sheets : 0, spec, supplier };
}

const JOB_COLS = `w.id, w.wo_no, w.qty, w.gross_qty, w.sheet_ups, w.qty_in_sheets, w.sheet_cut, w.cut_step_id, o.per_sheet,
  coalesce(w.due_date, o.due_date)::text as due, o.spec, o.center_traits`;
/** בן של קומבינציה ומשטח: הגיליונות שלהם אצל האב */
const NOT_PART = `not exists (select 1 from wo_parts p where p.child_wo_id = w.id) and not exists (select 1 from pallets pl where pl.dest_wo_id = w.id)`;

/** הפקעות שעוד צריכות נייר: פתוחות, ושלב הנייר במסלול שלהן עוד לא הסתיים */
export async function jobNeeds(sql: Sql, plantId: string): Promise<JobNeed[]> {
  const rows = await sql.query<JobRow>(
    `select ${JOB_COLS}
     from work_orders w join orders o on o.id = w.order_id
     where w.plant_id = $1 and ${OPEN_JOB} and ${NOT_PART}
       and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'paper' and s.status in ('pending', 'active'))
     order by w.wo_no
     limit 2000`,
    [plantId],
  );
  return rows.map(needOf);
}

export async function stockByKey(sql: Sql, plantId: string): Promise<Map<string, number>> {
  const rows = await sql<{ paper_key: string; sheets: number | string }>`select paper_key, sum(sheets) as sheets from paper_moves where plant_id = ${plantId} group by paper_key`;
  return new Map(rows.map((r) => [r.paper_key, Number(r.sheets)]));
}

export type StockRow = { key: string; spec: PaperSpec; name: string; sheets: number; kg: number; last: string };
export async function stockList(sql: Sql, plantId: string): Promise<StockRow[]> {
  const rows = await sql<{ paper_key: string; material: string; gsm: number | string; width_mm: number | string; length_mm: number | string; sheets: number | string; last: string }>`
    select paper_key, max(material) as material, max(gsm) as gsm, max(width_mm) as width_mm, max(length_mm) as length_mm, sum(sheets) as sheets, max(at)::text as last
    from paper_moves where plant_id = ${plantId} group by paper_key order by max(at) desc limit 300
  `;
  return rows.map((r) => {
    const spec = { material: r.material, gsm: Number(r.gsm), w: Number(r.width_mm), l: Number(r.length_mm) };
    const sheets = Number(r.sheets);
    return { key: r.paper_key, spec, name: paperName(spec), sheets, kg: Math.round(fromSheets(sheets, "kg", spec)), last: r.last };
  });
}

type PaperLineDb = {
  id: string;
  order_id: string;
  line_no: number;
  item_key: string;
  item_name: string;
  qty: number | string;
  unit: string;
  paper: PaperSpec | string;
  status: string;
  auto: string;
  number: number | string | null;
  supplier_key: string;
  supplier_name: string;
  due: string | null;
  received: number | string;
};
export type PaperLine = {
  id: string;
  orderId: string;
  lineNo: number;
  itemKey: string;
  name: string;
  spec: PaperSpec;
  key: string;
  unit: PaperUnit;
  qty: number;
  ordered: number;
  received: number;
  open: number;
  status: string;
  auto: string;
  number: number | null;
  supplierKey: string;
  supplierName: string;
  due: string | null;
};

const specOf = (v: PaperSpec | string): PaperSpec | null => {
  const o = typeof v === "string" ? (JSON.parse(v) as PaperSpec) : v;
  return o ? paperSpec(o.material, o.gsm, o.w, o.l) : null;
};

/** שורות הנייר בהזמנות הרכש של GOLD FLOW (לא בוטלו), עם מה שנקלט עליהן */
export async function paperLines(sql: Sql, plantId: string): Promise<PaperLine[]> {
  const rows = await sql<PaperLineDb>`
    select l.id, l.order_id, l.line_no, l.item_key, l.item_name, l.qty, l.unit, l.paper, o.status, o.auto, o.number, o.supplier_key, o.supplier_name,
      coalesce(l.due_date, o.due_date)::text as due,
      coalesce((select sum(r.sheets) from paper_receipt_lines r where r.plant_id = l.plant_id and r.po_line_id = l.id), 0) as received
    from purchase_lines l join purchase_orders o on o.id = l.order_id
    where l.plant_id = ${plantId} and l.paper is not null and o.status <> 'cancelled'
    order by o.created_at, l.line_no
  `;
  const out: PaperLine[] = [];
  for (const r of rows) {
    const spec = specOf(r.paper);
    if (!spec) continue;
    const unit = unitOf(r.unit);
    const ordered = toSheets(Number(r.qty), unit, spec);
    const received = Number(r.received);
    out.push({
      id: r.id,
      orderId: r.order_id,
      lineNo: r.line_no,
      itemKey: r.item_key,
      name: r.item_name || paperName(spec),
      spec,
      key: paperKey(spec),
      unit,
      qty: Number(r.qty),
      ordered,
      received,
      open: openOf(ordered, received),
      status: r.status,
      auto: r.auto,
      number: r.number === null ? null : Number(r.number),
      supplierKey: r.supplier_key,
      supplierName: r.supplier_name,
      due: r.due,
    });
  }
  return out;
}

export async function planFor(sql: Sql, plantId: string) {
  const [jobs, stock, lines] = await Promise.all([jobNeeds(sql, plantId), stockByKey(sql, plantId), paperLines(sql, plantId)]);
  const open = lines.filter((l) => l.status === "approved").map((l) => ({ lineId: l.id, key: l.key, open: l.open }));
  return { jobs, stock, lines, plan: planPaper(jobs, stock, open) };
}

type LinkRow = { po_line_id: string; wo_id: string; wo_no: string; sheets: number | string; status: string | null };
async function linksOf(sql: Sql, plantId: string): Promise<LinkRow[]> {
  return sql<LinkRow>`
    select k.po_line_id, k.wo_id, coalesce(w.wo_no, '') as wo_no, k.sheets, w.status
    from paper_need_links k left join work_orders w on w.id = k.wo_id
    where k.plant_id = ${plantId}
  `;
}

// ───────────── המסך של המנהל: "נייר לפקעות" ─────────────

export type DraftLineView = { lineId: string; orderId: string; supplierName: string; name: string; sheets: number; status: string; number: number | null; jobs: string[]; flags: LinkFlag[] };
export type PaperNeedsView = {
  keys: (KeyNeed & { name: string })[];
  groups: (DraftGroup & { name: string; inDraft: number | null })[];
  /** שורות שנפתחו לפקעות: טיוטה שלא תואמת את הצורך, או הזמנה מאושרת שהפקעות שלה השתנו */
  lines: DraftLineView[];
  /** צריך לעדכן טיוטות: מה שחסר שונה ממה שבטיוטות */
  stale: boolean;
  nodata: { woId: string; woNo: string }[];
  stock: StockRow[];
  receipts: PaperReceiptRow[];
};

export async function paperNeedsView(sql: Sql, plantId: string): Promise<PaperNeedsView> {
  const { jobs, lines, plan } = await planFor(sql, plantId);
  const links = await linksOf(sql, plantId);
  const drafts = lines.filter((l) => l.status === "draft" && l.auto === "paper");
  const inDraft = (g: DraftGroup) => drafts.find((l) => l.key === g.key && l.supplierName.toLowerCase() === g.supplier.toLowerCase());
  const groups = plan.groups.map((g) => {
    const d = inDraft(g);
    return { ...g, name: paperName(g.spec), inDraft: d ? d.ordered : null };
  });
  const linked = lines.filter((l) => links.some((k) => k.po_line_id === l.id));
  const lineViews: DraftLineView[] = linked.map((l) => {
    const mine = links.filter((k) => k.po_line_id === l.id);
    // בהזמנה מאושרת הצורך כבר מכוסה ממנה, לכן "עכשיו" = הצורך של הפקע כולו; בטיוטה — מה שחסר לה
    const nowOf = new Map(
      mine.map((k) => {
        const cover = plan.jobs.find((j) => j.woId === k.wo_id);
        const live = k.status && ["draft", "held", "released"].includes(k.status) ? cover : undefined;
        return [k.wo_id, live ? (l.status === "draft" ? live.missing : live.fromOrder + live.missing) : 0];
      }),
    );
    return {
      lineId: l.id,
      orderId: l.orderId,
      supplierName: l.supplierName,
      name: l.name,
      sheets: l.ordered,
      status: l.status,
      number: l.number,
      jobs: mine.map((k) => k.wo_no),
      flags: linkFlags(mine.map((k) => ({ woId: k.wo_id, woNo: k.wo_no, sheets: Number(k.sheets) })), nowOf),
    };
  });
  const stale =
    groups.some((g) => g.inDraft === null || Math.abs(g.inDraft - g.sheets) > 0.5) ||
    drafts.some((d) => !plan.groups.some((g) => g.key === d.key && g.supplier.toLowerCase() === d.supplierName.toLowerCase())) ||
    lineViews.some((v) => v.status === "draft" && v.flags.length > 0);
  return {
    keys: plan.keys.map((k) => ({ ...k, name: paperName(k.spec) })),
    groups,
    lines: lineViews.filter((v) => v.flags.length || v.status === "draft"),
    stale,
    nodata: plan.jobs.filter((j) => j.state === "nodata").map((j) => ({ woId: j.woId, woNo: jobs.find((x) => x.woId === j.woId)?.woNo ?? "" })),
    stock: await stockList(sql, plantId),
    receipts: await recentPaperReceipts(sql, plantId),
  };
}

/** מפתח הספק בחשבשבת לפי השם: מההזמנה האחרונה שלו שיש בה מפתח */
async function supplierKeyFor(sql: Sql, plantId: string, name: string): Promise<string> {
  if (!name) return "";
  const r = await sql<{ supplier_key: string }>`
    select supplier_key from purchase_orders where plant_id = ${plantId} and lower(supplier_name) = lower(${name}) and supplier_key <> ''
    order by created_at desc limit 1
  `;
  return r[0]?.supplier_key ?? "";
}

/** המק״ט של אותו נייר מהשורה האחרונה שהיה לה מק״ט */
function itemKeyFor(lines: PaperLine[], key: string): string {
  return [...lines].reverse().find((l) => l.key === key && l.itemKey)?.itemKey ?? "";
}

/**
 * "עדכון טיוטות": הטיוטות של נייר לפקעות (auto = 'paper') מתיישרות עם מה שחסר עכשיו. טיוטה לכל ספק, שורה לכל סוג נייר,
 * הכמות בגיליונות (או ביחידה שהמנהל קבע בשורה), מקושרת לפקעות. שורה שכבר לא צריך — יוצאת מהטיוטה; טיוטה ריקה שלא קיבלה מספר — נמחקת.
 * הזמנה מאושרת לא נוגעים בה.
 */
export async function syncPaperDrafts(sql: Sql, member: Member): Promise<{ orders: number; lines: number; removed: number }> {
  const plantId = member.plantId;
  const who = { id: member.userId, name: member.displayName };
  const { lines, plan } = await planFor(sql, plantId);
  const drafts = lines.filter((l) => l.status === "draft" && l.auto === "paper");
  const orderRows = await sql<{ id: string; supplier_name: string; number: number | string | null }>`
    select id, supplier_name, number from purchase_orders where plant_id = ${plantId} and status = 'draft' and auto = 'paper'
  `;
  const orders = new Map(orderRows.map((o) => [o.supplier_name.toLowerCase(), o.id]));
  const touched = new Set<string>();
  const touchedOrders = new Set<string>();
  let created = 0;
  for (const g of plan.groups) {
    let orderId = orders.get(g.supplier.toLowerCase());
    if (!orderId) {
      orderId = crypto.randomUUID();
      const key = await supplierKeyFor(sql, plantId, g.supplier);
      await sql`
        insert into purchase_orders (id, plant_id, supplier_key, supplier_name, created_by, created_by_name, auto, internal_note)
        values (${orderId}, ${plantId}, ${key}, ${g.supplier}, ${member.userId}, ${member.displayName}, 'paper', 'נייר לפקעות · נפתחה מהצורך של הפקעות')
      `;
      await logOrder(sql, plantId, orderId, who, "create", { auto: "paper", supplier: g.supplier });
      orders.set(g.supplier.toLowerCase(), orderId);
      created++;
    }
    touchedOrders.add(orderId);
    const jobNos = g.jobs.map((j) => j.woNo);
    const details = `לפקעות: ${jobNos.join(", ")}`.slice(0, 400);
    const existing = drafts.find((l) => l.orderId === orderId && l.key === g.key);
    let lineId: string;
    if (existing) {
      lineId = existing.id;
      await sql`
        update purchase_lines set qty = ${fromSheets(g.sheets, existing.unit, g.spec)}, details = ${details}, job_no = ${jobNos[0]!.slice(0, 20)}, due_date = ${g.due}::date
        where id = ${lineId} and plant_id = ${plantId}
      `;
    } else {
      lineId = crypto.randomUUID();
      const no = (await sql<{ n: number | string }>`select coalesce(max(line_no), 0) + 1 as n from purchase_lines where order_id = ${orderId}`)[0]!.n;
      await sql`
        insert into purchase_lines (id, order_id, plant_id, line_no, item_key, item_name, details, qty, unit, price, currency, due_date, job_no, paper)
        values (${lineId}, ${orderId}, ${plantId}, ${Number(no)}, ${itemKeyFor(lines, g.key)}, ${paperName(g.spec)}, ${details}, ${g.sheets}, ${UNIT_TEXT.sheets}, 0, 'ש"ח',
                ${g.due}::date, ${jobNos[0]!.slice(0, 20)}, ${JSON.stringify(g.spec)}::jsonb)
      `;
    }
    touched.add(lineId);
    await sql`delete from paper_need_links where plant_id = ${plantId} and po_line_id = ${lineId}`;
    for (const j of g.jobs) await sql`insert into paper_need_links (plant_id, po_line_id, wo_id, sheets) values (${plantId}, ${lineId}, ${j.woId}, ${j.sheets})`;
  }
  let removed = 0;
  for (const d of drafts) {
    if (touched.has(d.id)) continue;
    await sql`delete from paper_need_links where plant_id = ${plantId} and po_line_id = ${d.id}`;
    await sql`delete from purchase_lines where id = ${d.id} and plant_id = ${plantId}`;
    removed++;
    touchedOrders.add(d.orderId);
  }
  for (const o of orderRows) {
    const left = (await sql<{ n: number | string }>`select count(*) as n from purchase_lines where order_id = ${o.id}`)[0]!;
    if (Number(left.n) === 0 && o.number === null) {
      await logOrder(sql, plantId, o.id, who, "delete-draft", { reason: "אין צורך בנייר לפקעות" });
      await sql`delete from purchase_orders where id = ${o.id} and plant_id = ${plantId} and status = 'draft'`;
    } else if (touchedOrders.has(o.id)) {
      // שורות לפי הסדר אחרי הוספה / הסרה
      await sql`
        update purchase_lines l set line_no = x.n
        from (select id, row_number() over (order by line_no) as n from purchase_lines where order_id = ${o.id}) x
        where l.id = x.id
      `;
      await sql`update purchase_orders set updated_at = now() where id = ${o.id}`;
      await logOrder(sql, plantId, o.id, who, "paper-sync", {});
    }
  }
  return { orders: created, lines: touched.size, removed };
}

// ───────────── הפקע: יש במלאי / הוזמן / חסר ─────────────

export type JobPaperStatus = { state: JobCover["state"] | "draft" | "none"; name: string; sheets: number; fromStock: number; fromOrder: number; missing: number; orders: { id: string; number: number | null; status: string }[] };

export async function jobPaperStatus(sql: Sql, plantId: string, woId: string): Promise<JobPaperStatus> {
  const { jobs, lines, plan } = await planFor(sql, plantId);
  const job = jobs.find((j) => j.woId === woId);
  if (!job) return { state: "none", name: "", sheets: 0, fromStock: 0, fromOrder: 0, missing: 0, orders: [] };
  const cover = plan.jobs.find((j) => j.woId === woId)!;
  const links = await sql<{ po_line_id: string }>`select po_line_id from paper_need_links where plant_id = ${plantId} and wo_id = ${woId}`;
  const mine = lines.filter((l) => links.some((k) => k.po_line_id === l.id));
  const orders = [...new Map(mine.map((l) => [l.orderId, { id: l.orderId, number: l.number, status: l.status }])).values()];
  const inDraft = cover.state === "missing" && mine.some((l) => l.status === "draft" && l.key === cover.key);
  return {
    state: inDraft ? "draft" : cover.state,
    name: job.spec ? paperName(job.spec) : "",
    sheets: cover.sheets,
    fromStock: cover.fromStock,
    fromOrder: cover.fromOrder,
    missing: cover.missing,
    orders,
  };
}

// ───────────── המחסן: קליטת נייר ─────────────

/** הזמנות נייר מאושרות עם יתרה, למחסנאי (בלי מחירים) */
export async function paperPos(sql: Sql, plantId: string): Promise<PaperPo[]> {
  const lines = (await paperLines(sql, plantId)).filter((l) => l.status === "approved");
  const by = new Map<string, PaperPo>();
  for (const l of lines) {
    const po = by.get(l.orderId) ?? { id: l.orderId, number: l.number, supplierKey: l.supplierKey, supplierName: l.supplierName, due: null, lines: [] };
    po.lines.push({ lineId: l.id, lineNo: l.lineNo, name: l.name, spec: l.spec, ordered: l.ordered, unit: l.unit, received: l.received, open: l.open });
    if (l.due && (!po.due || l.due < po.due)) po.due = l.due;
    by.set(l.orderId, po);
  }
  return [...by.values()].filter((p) => p.lines.some((l) => l.open > 0)).sort((a, b) => (a.due ?? "9").localeCompare(b.due ?? "9") || (b.number ?? 0) - (a.number ?? 0));
}

export type PaperReceiveInput = { poId: string | null; supplierName: string; lines: PaperLineInput[]; noteNumber: string; photo: string; note: string };

/**
 * קליטת נייר. נבדק שוב מול ההזמנה (rules/paper checkPaperReceipt). המלאי עולה מיד (paper_moves), השורה בהזמנה נשארת פתוחה ליתרה.
 * פער או בלי הזמנה → משימה למנהל ורשומה "לבדיקה" במסך נייר לפקעות. הזמנה שכבר נקראה מחשבשבת → גם קבלה רגילה (ת.מ. רכש, 26/K)
 * דרך receive של חלק 5, כדי שהמחסנאי לא יקלוט פעמיים; אם אי אפשר — נרשם למה, והמשרד ממשיך מ"קבלת סחורה".
 */
export async function receivePaper(sql: Sql, member: Member, input: PaperReceiveInput): Promise<{ id: string; check: PaperCheck; hash: string }> {
  if (input.photo.length > MAX_PHOTO) throw new MesError("הצילום גדול מדי");
  if (input.photo && !/^data:(image\/(jpeg|png|webp)|application\/pdf);base64,/.test(input.photo)) throw new MesError("הצילום לא תקין");
  const po = input.poId ? ((await paperPos(sql, member.plantId)).find((p) => p.id === input.poId) ?? null) : null;
  if (input.poId && !po) throw new MesError("ההזמנה לא נמצאה ברשימת הזמנות הנייר הפתוחות — רעננו ונסו שוב");
  const check = checkPaperReceipt(po, input.lines, Boolean(input.photo));
  if (check.stop.length) throw new MesError(check.stop.join(" · "));
  const { duplicateNote } = await import("@/modules/purchasing/server/receive.server");
  const dup = await duplicateNote(sql, member.plantId, { key: po?.supplierKey ?? "", name: po?.supplierName ?? input.supplierName }, input.noteNumber);
  if (dup) throw new MesError(`תעודה ${input.noteNumber.trim()} של הספק כבר נקלטה (${dup})`);
  const photo = input.photo && blobReady() ? await saveDataUrl(member.plantId, "paper-receipts", input.photo) : input.photo;
  const id = crypto.randomUUID();
  await sql`
    insert into paper_receipts (id, plant_id, po_id, po_number, without_po, supplier_key, supplier_name, note_number, photo, note, warn, received_by, received_by_name)
    values (${id}, ${member.plantId}, ${po?.id ?? null}, ${po?.number ?? null}, ${!po}, ${po?.supplierKey ?? ""}, ${po?.supplierName ?? input.supplierName.trim()},
            ${input.noteNumber.trim()}, ${photo}, ${input.note.trim()}, ${check.warn.join("\n").slice(0, 2000)}, ${member.userId}, ${member.displayName})
  `;
  let no = 0;
  for (const [i, x] of input.lines.entries()) {
    const c = check.lines[i]!;
    if (!(x.qty > 0) || !c.spec) continue;
    no++;
    const key = paperKey(c.spec);
    await sql`
      insert into paper_receipt_lines (id, receipt_id, plant_id, line_no, po_line_id, paper_key, material, gsm, width_mm, length_mm, qty, unit, sheets, warn)
      values (${crypto.randomUUID()}, ${id}, ${member.plantId}, ${no}, ${po ? x.poLineId : null}, ${key}, ${c.spec.material}, ${c.spec.gsm}, ${c.spec.w}, ${c.spec.l},
              ${x.qty}, ${x.unit}, ${c.sheets}, ${c.warn.join("\n").slice(0, 1000)})
    `;
    await sql`
      insert into paper_moves (id, plant_id, kind, paper_key, material, gsm, width_mm, length_mm, sheets, receipt_id, by_id, by_name)
      values (${crypto.randomUUID()}, ${member.plantId}, 'receipt', ${key}, ${c.spec.material}, ${c.spec.gsm}, ${c.spec.w}, ${c.spec.l}, ${c.sheets}, ${id}, ${member.userId}, ${member.displayName})
    `;
  }
  const hash = po ? await hashReceipt(sql, member, id, po, input, check) : "";
  if (check.warn.length) await paperTask(sql, member, id, po, check);
  return { id, check, hash };
}

/** ההזמנה כבר נקראה מחשבשבת: אותה קבלה גם כ־ת.מ. רכש (חלק 5), ביחידה של השורה בהזמנה */
async function hashReceipt(sql: Sql, member: Member, id: string, po: PaperPo, input: PaperReceiveInput, check: PaperCheck): Promise<string> {
  let note = "";
  try {
    const { openOrders, receive } = await import("@/modules/purchasing/server/receive.server");
    const hp = po.number ? (await openOrders(sql, member.plantId)).pos.find((p) => p.number === po.number && p.supplierKey.toUpperCase() === po.supplierKey.toUpperCase()) : undefined;
    if (!hp) note = "ההזמנה עוד לא נקראה מחשבשבת — הקבלה לחשבשבת נעשית אחר כך מ\"קבלת סחורה\"";
    else {
      const lines = input.lines
        .map((x, i) => ({ x, c: check.lines[i]!, pl: po.lines.find((l) => l.lineId === x.poLineId) }))
        .filter((r) => r.pl && r.x.qty > 0 && r.c.spec)
        .map((r) => ({ hl: hp.lines.find((h) => h.line === r.pl!.lineNo), qty: fromSheets(r.c.sheets, r.pl!.unit, r.c.spec!) }))
        .filter((r) => r.hl)
        .map((r) => ({ lineId: r.hl!.lineId, qty: r.qty }));
      if (!lines.length) note = "השורות לא נמצאו בהזמנה שבחשבשבת — הקבלה לחשבשבת נעשית מ\"קבלת סחורה\"";
      else {
        const done = await receive(sql, member, { poNumber: hp.number, supplierKey: hp.supplierKey, lines, noteNumber: input.noteNumber, photo: input.photo, note: `קליטת נייר · ${input.note}`.slice(0, 300) }, { fromPaper: id });
        const { receiptNumberText } = await import("@/modules/purchasing/rules/receipt");
        await sql`update paper_receipts set hash_receipt_id = ${done.id} where id = ${id} and plant_id = ${member.plantId}`;
        return receiptNumberText(done.number);
      }
    }
  } catch (e) {
    note = `הקבלה לחשבשבת לא נרשמה: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300);
  }
  await sql`update paper_receipts set hash_note = ${note} where id = ${id} and plant_id = ${member.plantId}`;
  return "";
}

async function paperTask(sql: Sql, member: Member, id: string, po: PaperPo | null, check: PaperCheck) {
  try {
    const due = addWorkdays(israelYmd(), 0, isBusinessDay);
    const what = po ? `הזמנה ${po.number ?? ""}` : "בלי הזמנה";
    const title = `קליטת נייר · ${po?.supplierName || "ספק"} · ${what}: לבדיקה`.slice(0, 200);
    const description = [`קליטת נייר ${what}`, `קיבל: ${member.displayName}`, ...check.warn, "מסך: רכש ← נייר לפקעות."].join("\n");
    const taskId = `paper-receipt-${id}`;
    await sql`
      insert into tasks (id, plant_id, title, description, admin_note, status, priority, assignee_role, start_date, due_date, created_by, created_by_name)
      values (${taskId}, ${member.plantId}, ${title}, ${description}, '', 'todo', 'high', 'admin', ${due}::date, ${due}::date, ${member.userId}, ${member.displayName})
      on conflict (id) do nothing
    `;
  } catch (e) {
    console.error("[paper-receipt-task]", e instanceof Error ? e.message : e);
  }
}

export type PaperReceiptRow = { id: string; at: string; by: string; supplierName: string; poNumber: number | null; withoutPo: boolean; warn: string[]; reviewed: string; hashNote: string; hashReceiptId: string; sheets: number; photo: string };
export async function recentPaperReceipts(sql: Sql, plantId: string, days = 30): Promise<PaperReceiptRow[]> {
  const rows = await sql<{
    id: string;
    received_at: string;
    received_by_name: string;
    supplier_name: string;
    po_number: number | string | null;
    without_po: boolean;
    warn: string;
    reviewed_by_name: string;
    reviewed_at: string | null;
    hash_note: string;
    hash_receipt_id: string | null;
    photo: string;
    sheets: number | string;
  }>`
    select r.id, r.received_at::text as received_at, r.received_by_name, r.supplier_name, r.po_number, r.without_po, r.warn, r.reviewed_by_name, r.reviewed_at::text as reviewed_at,
      r.hash_note, r.hash_receipt_id, r.photo, coalesce((select sum(l.sheets) from paper_receipt_lines l where l.receipt_id = r.id), 0) as sheets
    from paper_receipts r where r.plant_id = ${plantId} and r.received_at >= now() - make_interval(days => ${days})
    order by r.received_at desc limit 100
  `;
  return rows.map((r) => ({
    id: r.id,
    at: r.received_at,
    by: r.received_by_name,
    supplierName: r.supplier_name,
    poNumber: r.po_number === null ? null : Number(r.po_number),
    withoutPo: r.without_po,
    warn: r.warn ? r.warn.split("\n") : [],
    reviewed: r.reviewed_at ? r.reviewed_by_name || "✓" : "",
    hashNote: r.hash_note,
    hashReceiptId: r.hash_receipt_id ?? "",
    sheets: Number(r.sheets),
    photo: viewUrl(r.photo),
  }));
}

export async function reviewPaperReceipt(sql: Sql, member: Member, id: string): Promise<void> {
  const done = await sql<{ id: string }>`
    update paper_receipts set reviewed_at = now(), reviewed_by_name = ${member.displayName} where id = ${id} and plant_id = ${member.plantId} and reviewed_at is null returning id
  `;
  if (!done.length) throw new MesError("הקליטה לא נמצאה או שכבר נבדקה");
  await sql`update tasks set status = 'done' where id = ${`paper-receipt-${id}`} and plant_id = ${member.plantId} and status <> 'done'`;
}

/** ספירה: מה שיש באמת במחסן. נרשם ההפרש מהמלאי שבמערכת */
export async function countPaper(sql: Sql, member: Member, input: { material: string; gsm: number; w: number; l: number; sheets: number; note: string }): Promise<{ diff: number }> {
  const spec = paperSpec(input.material, input.gsm, input.w, input.l);
  if (!spec) throw new MesError("חסרים משקל וגודל גיליון");
  if (!Number.isFinite(input.sheets) || input.sheets < 0 || input.sheets > 99_999_999) throw new MesError("כמות לא תקינה");
  const key = paperKey(spec);
  const now = (await stockByKey(sql, member.plantId)).get(key) ?? 0;
  const diff = Math.round(input.sheets) - now;
  if (diff === 0) return { diff };
  await sql`
    insert into paper_moves (id, plant_id, kind, paper_key, material, gsm, width_mm, length_mm, sheets, note, by_id, by_name)
    values (${crypto.randomUUID()}, ${member.plantId}, 'count', ${key}, ${spec.material}, ${spec.gsm}, ${spec.w}, ${spec.l}, ${diff}, ${input.note.trim().slice(0, 300)}, ${member.userId}, ${member.displayName})
  `;
  return { diff };
}

/**
 * שלב הנייר של הפקע הסתיים (השקע אחרי מעבר שלב): הגיליונות שלה יוצאים מהמלאי, פעם אחת לפקע. רק נייר שיש לו תנועות במלאי
 * (נייר שלא נקלט כאן לא יוצא מאפס), ולא מתחת לאפס. לא זורק.
 */
export async function issueForJobs(sql: Sql, plantId: string, woIds: string[]): Promise<number> {
  if (!woIds.length) return 0;
  const rows = await sql.query<JobRow>(
    `select ${JOB_COLS}
     from work_orders w join orders o on o.id = w.order_id
     where w.plant_id = $1 and w.id = any($2::text[]) and w.status <> 'cancelled' and ${NOT_PART}
       and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'paper' and s.status = 'done')
       and not exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'paper' and s.status in ('pending', 'active'))
       and not exists (select 1 from paper_moves m where m.plant_id = w.plant_id and m.wo_id = w.id and m.kind = 'issue')`,
    [plantId, woIds],
  );
  let n = 0;
  for (const r of rows) {
    const need = needOf(r);
    if (!need.spec || !(need.sheets > 0)) continue;
    const key = paperKey(need.spec);
    const have = (await stockByKey(sql, plantId)).get(key);
    if (have === undefined || !(have > 0)) continue;
    const out = Math.min(have, need.sheets);
    await sql`
      insert into paper_moves (id, plant_id, kind, paper_key, material, gsm, width_mm, length_mm, sheets, wo_id, note, by_name)
      values (${crypto.randomUUID()}, ${plantId}, 'issue', ${key}, ${need.spec.material}, ${need.spec.gsm}, ${need.spec.w}, ${need.spec.l}, ${-out}, ${r.id}, ${`פקע ${r.wo_no}`}, ${SYSTEM.name})
      on conflict do nothing
    `;
    n++;
  }
  return n;
}
