/**
 * שמירת הצעת מחיר, רשימה, ופתיחת הזמנה מהצעה שמורה.
 *
 * לא עושה: לא מחשב מחיר בעצמו (quote.ts, quote-rules.ts).
 */
import { quoteTerms } from "@/lib/mes/rules/payment-terms";
import { quoteJobSpec, quoteJobTraits } from "@/lib/mes/rules/quote-job";
import { quoteRoute } from "@/lib/mes/api/copy";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { itemCardFor, nextAuxJobNo } from "@/lib/mes/api/aux-items";
import { chargeLine, QUOTE_CHARGE_ITEM } from "@/lib/mes/rules/aux-item";
import { emptySpec } from "@/lib/mes/catalog";
import { customerDeliveryDefault } from "@/lib/mes/api/customer-delivery";
import { inheritDeliveryMethod } from "@/lib/mes/rules/delivery-method";
import { calcQuote, customerBlock, itemAt, MAX_ITEMS, newQuoteInput, glueOf, grade, MAX_TIERS, paperName, readQuoteInput, sideBActive, sideBInput, stageOf, STEPS, workRoute, type QuoteCalc, type QuoteInput, type StepId } from "@/lib/mes/quote";
import { sideBRoute, syncSideB, writeRoute } from "@/lib/mes/api/side-b";
import { businessDue, isoDate, israelToday } from "@/lib/mes/rules/business-days";
import { parseRules, type QuoteRuleView } from "@/lib/mes/quote-rules";
import { likePattern } from "@/lib/mes/rules/text";
import { EXPIRED_MSG, quoteExpired, quoteValidUntil } from "@/lib/mes/rules/quote-expiry";
import { israelYmd } from "@/lib/mes/rules/dates";
import type { ManagerRole } from "@/lib/mes/rules/roles";
import { agentScope } from "@/lib/mes/api/scope";
import { MesError, plantHasModule, requireMember, requireModule, requireRole, settle as settleWith, type Result } from "@/lib/mes/api/core";
import { moduleActive } from "@/lib/platform/module-registry";
import { dieUsable, DIE_STATUS, dotKey, isDieStatus } from "@/lib/mes/rules/dies";
import { jobDot } from "@/lib/mes/api/dies";
import { packOf, paperKey } from "@/lib/mes/api/master-pack";
import { packOfTraits } from "@/lib/mes/api/dot-defaults";
import { activeRoute, kindResolver } from "@/lib/mes/plant-stages";
import { createItemCore, itemForLine } from "@/lib/mes/api/items";
import { salesAgents } from "@/lib/mes/api/sales-agents";
import { agentEmailOf } from "@/lib/mes/rules/quote-wa";

import { firstHard, lineHashIssues } from "@/lib/mes/rules/order-hash";
import { blockReasons, orderLineHashChecks } from "@/lib/mes/rules/order-hash-checks";
import { isNoItemCode } from "@/lib/mes/rules/hash-limits";
class QuoteError extends MesError {}


function str(v: unknown, max = 160): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

const asInput = readQuoteInput;

/** קושי התחנות בהערה של ההזמנה: מה שהתמחור השתמש בו (אוטומטי או ידני) */
function difficultyNote(input: QuoteInput, priced: QuoteCalc): string {
  const parts: string[] = [];
  for (const info of priced.levels) {
    const step = STEPS.find((row) => row.id === info.stepId);
    if (!step || !input.steps[step.id] || !step.centerId) continue;
    const name = step.id === "glue" ? `${step.label} ${glueOf(input.picks.glue || input.glueType).name}` : `${step.label} ${grade(info.used).name}`;
    parts.push(info.manual ? `${name} (ידני)` : info.why ? `${name} · ${info.why}` : name);
  }
  return parts.length ? `דרגות קושי: ${parts.join(", ")}` : "";
}

/** המחירון שההצעה נשלחה איתו: הצעה שנשלחה לא זזה כשהמחירון משתנה */
function frozenBook(payload: unknown): QuoteRuleView | null {
  if (!payload || typeof payload !== "object") return null;
  const book = (payload as { book?: unknown }).book;
  return book && typeof book === "object" ? parseRules(book) : null;
}

const readyForCustomer = customerBlock;

/* ───────────── DOT: מבלט במחסן, יח׳ במבלט, אריזת מאסטר, גיליונות במשטח ───────────── */

export type DotInfo = {
  dot: string;
  /** null = אין DOT */
  dieInStore: boolean | null;
  dieStatus: string;
  dieLocation: string;
  ups: number;
  upsFrom: string;
  perCarton: number;
  cartonsPerPallet: number;
  packFrom: string;
  sheetsPerPallet: number;
  palletFrom: string;
};

const firstNumber = (text: string) => {
  const m = /\d+(?:\.\d+)?/.exec(text.replace(/,/g, ""));
  return m ? Math.round(Number(m[0])) : 0;
};

/**
 * מה ידוע על DOT, לפי הסדר של ההחלטה: אריזת המאסטר השמורה (DOT + נייר), ואם אין — המשתמש רושם.
 * קריאה בלבד: לא יוצר רשומת מבלט ולא משנה ברירות מחדל (dotPackDefault כן כותב — לכן לא משתמשים בו כאן).
 */
export async function dotInfo(plantId: string, dot: string, paperName: string, gsm: number, paperId: string, exceptQuoteId = ""): Promise<DotInfo> {
  const key = dotKey(dot);
  const out: DotInfo = { dot, dieInStore: null, dieStatus: "", dieLocation: "", ups: 0, upsFrom: "", perCarton: 0, cartonsPerPallet: 0, packFrom: "", sheetsPerPallet: 0, palletFrom: "" };
  if (!key) return out;
  const sql = await getSql();
  const die = (await sql<{ status: string; location: string; pack_per_carton: string }>`
    select status, location, pack_per_carton from dies where plant_id = ${plantId} and dot_key = ${key}
  `)[0];
  out.dieInStore = Boolean(die && dieUsable(die.status));
  out.dieStatus = die && isDieStatus(die.status) ? DIE_STATUS[die.status] : "";
  out.dieLocation = die?.location ?? "";
  const digits = (key.match(/\d+/g) ?? []).sort((a, b) => b.length - a.length)[0] ?? "";
  const like = `%${(digits.length >= 3 ? digits : key).replace(/[%_\\]/g, "")}%`;
  const orders = (await sql<{ per_sheet: number; center_traits: string | null; spec: string | null; order_code: string }>`
    select o.per_sheet, o.center_traits, o.spec, o.order_code from orders o
    where o.plant_id = ${plantId} and not o.aux and (o.center_traits ilike ${like} or o.spec ilike ${like})
    order by o.created_at desc limit 300
  `).filter((row) => dotKey(jobDot(row.center_traits, row.spec)) === key);
  const withUps = orders.find((row) => Number(row.per_sheet) > 0);
  if (withUps) {
    out.ups = Math.round(Number(withUps.per_sheet));
    out.upsFrom = `מהזמנה ${withUps.order_code}`;
  }
  // אריזת מאסטר: אותו DOT ואותו נייר קודם, אחר כך אותו DOT. בקשת לקוח לא נחשבת
  const parse = (raw: string | null) => {
    try {
      return JSON.parse(raw || "{}") as Record<string, Record<string, unknown>>;
    } catch {
      return {};
    }
  };
  const wanted = `${paperName.trim().toLowerCase()}|${gsm > 0 ? String(gsm) : ""}`;
  const packs = orders
    .map((row) => ({ row, t: parse(row.center_traits) }))
    .filter(({ t }) => !String(t.pack?.customerRequest ?? "").trim())
    .map(({ row, t }) => ({ row, samePaper: paperKey(t) === wanted, per: firstNumber(packOfTraits(t).perCarton), pallets: firstNumber(packOf(t).cartonsPerPallet) }))
    .filter((p) => p.per > 0 || p.pallets > 0);
  const pack = packs.find((p) => p.samePaper && p.per > 0) ?? packs.find((p) => p.per > 0);
  const dieCarton = firstNumber(die?.pack_per_carton ?? "");
  if (dieCarton > 0) {
    out.perCarton = dieCarton;
    out.packFrom = "מאריזת ה־DOT";
  } else if (pack) {
    out.perCarton = pack.per;
    out.packFrom = `מהזמנה ${pack.row.order_code}`;
  }
  const pallet = packs.find((p) => p.samePaper && p.pallets > 0) ?? packs.find((p) => p.pallets > 0);
  if (pallet) out.cartonsPerPallet = pallet.pallets;
  // גיליונות במשטח לא נשמרים באריזת המאסטר: מההצעה הקודמת עם אותו DOT (ואותו נייר, אם יש)
  const quotes = await sql<{ id: string; quote_no: string; payload: string }>`
    select id, quote_no, payload from quotes where plant_id = ${plantId} and id <> ${exceptQuoteId} and payload ilike ${like}
    order by updated_at desc limit 50
  `;
  const prior = quotes
    .map((row) => {
      try {
        return { row, input: readQuoteInput(JSON.parse(row.payload)) };
      } catch {
        return null;
      }
    })
    .filter((q): q is { row: { id: string; quote_no: string; payload: string }; input: QuoteInput } => Boolean(q && dotKey(q.input.dot) === key && q.input.sheetsPerPallet > 0));
  const palletQuote = prior.find((q) => q.input.paperId === paperId && q.input.gsm === gsm) ?? prior[0];
  if (palletQuote) {
    out.sheetsPerPallet = palletQuote.input.sheetsPerPallet;
    out.palletFrom = `מהצעה ${palletQuote.row.quote_no}`;
  }
  return out;
}

export const quoteDotInfo = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { dot: str(o.dot, 40), paperId: str(o.paperId, 40), gsm: Math.round(num(o.gsm)), quoteId: str(o.quoteId, 80) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DotInfo>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      return dotInfo(member.plantId, data.dot, paperName(data.paperId, await plantRules(member.plantId)), data.gsm, data.paperId, data.quoteId);
    });
  });

/** תנאי התשלום בכרטיס הלקוח (לפי שם) */
export async function cardTerms(plantId: string, customer: string): Promise<string> {
  if (!customer.trim()) return "";
  const sql = await getSql();
  const row = (await sql<{ payment_terms: string }>`select payment_terms from customers where plant_id = ${plantId} and name = ${customer.trim()} limit 1`)[0];
  return row?.payment_terms ?? "";
}

/** המבלט במחסן לפי DOT — לחישוב בשרת (מבלט חדש נכנס לעלות) */
async function dieInStoreOf(plantId: string, dot: string): Promise<boolean | null> {
  const key = dotKey(dot);
  if (!key) return null;
  const sql = await getSql();
  const die = (await sql<{ status: string }>`select status from dies where plant_id = ${plantId} and dot_key = ${key}`)[0];
  return Boolean(die && dieUsable(die.status));
}

/** מנהל עם תפקיד מכירות (או בעלים); roles — תפקידים נוספים שמותרים (רשימת ההצעות להעתקה: ייצור, אדמיניסטרטיבי) */
async function managerPlant(userId: string, roles: ManagerRole[] = ["sales"]): Promise<string> {
  return (await quoteMember(userId, roles)).plantId;
}

/** כל פונקציה של ההצעות עוברת כאן: מודול הצעות המחיר כבוי במפעל = סירוב (הבעלים 13.12.2026: "הצעות מחיר צריכות להיות מודול נפרד") */
async function quoteMember(userId: string, roles: ManagerRole[] = ["sales"]) {
  const member = await requireMember(userId);
  if (member.role !== "manager") throw new QuoteError("הפעולה שמורה למנהל");
  requireModule(member, "quotes");
  requireRole(member, ...roles);
  return member;
}

/** מנהל מכירות בלבד: ההצעות שהוא פתח, או של לקוח שהוא הסוכן שלו (תנאי SQL על q, הפרמטר — מזהה הסוכן) */
const MINE = (n: string) => `(${n} = '' or q.created_by = ${n} or exists (select 1 from customers c where c.plant_id = q.plant_id and c.name = q.customer and c.agent_user_id = ${n}))`;

export async function plantRules(plantId: string) {
  const sql = await getSql();
  try {
    const saved = await sql<{ payload: string }>`select payload from quote_rules where plant_id = ${plantId}`;
    return parseRules(saved[0] ? JSON.parse(saved[0].payload) : null);
  } catch {
    return parseRules(null);
  }
}

const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי לשמור את ההצעה");

export const getQuoteRules = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<QuoteRuleView>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId).catch(async (error) => {
        if (!(error instanceof QuoteError) || error.message !== "הפעולה שמורה למנהל") throw error;
        const sql = await getSql();
        const rows = await sql<{ plant_id: string }>`select plant_id from members where user_id = ${context.userId}`;
        const row = rows[0];
        if (!row) throw new QuoteError("אין מפעל לחשבון");
        if (!(await plantHasModule(row.plant_id, "quotes", sql))) throw new QuoteError("מודול הצעות מחיר לא פעיל במפעל");
        return row.plant_id;
      });
      const sql = await getSql();
      let raw: unknown = null;
      try {
        const saved = await sql<{ payload: string }>`select payload from quote_rules where plant_id = ${plantId}`;
        raw = saved[0] ? JSON.parse(saved[0].payload) : null;
      } catch {
        raw = null;
      }
      return parseRules(raw);
    });
  });

/** דקות מהשמירה הקודמת שאחריהן שמירה עם שינוי פותחת גרסה חדשה */
export const VERSION_GAP_MIN = 30;

export const saveQuoteRules = createServerFn({ method: "POST" })
  .validator((input: unknown) => parseRules(input))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      const sql = await getSql();
      const payload = JSON.stringify(data);
      await sql`
        insert into quote_rules (plant_id, payload)
        values (${plantId}, ${payload})
        on conflict (plant_id) do update set payload = ${payload}
      `;
      return true;
    });
  });

async function nextQuoteNo(plantId: string) {
  const sql = await getSql();
  const year = new Date().getFullYear();
  await sql`
    insert into plant_counters (plant_id, next_order, next_job, order_year)
    values (${plantId}, 1, 1, ${year})
    on conflict (plant_id) do nothing
  `;
  await sql`
    update plant_counters
    set quote_year = ${year},
        next_quote = case when quote_year = ${year} then next_quote else 1 end
    where plant_id = ${plantId}
  `;
  const rows = await sql<{ n: number }>`
    update plant_counters set next_quote = next_quote + 1
    where plant_id = ${plantId}
    returning (next_quote - 1) as n
  `;
  const n = Number(rows[0]?.n);
  if (!n) throw new QuoteError("לא הצלחתי למספר את ההצעה");
  return n;
}

async function nextOrderBits(plantId: string) {
  const sql = await getSql();
  const year = new Date().getFullYear();
  const prefix = `${String(year % 100).padStart(2, "0")}/%`;
  await sql`
    insert into plant_counters (plant_id, next_order, next_job, order_year)
    values (${plantId}, 1, 1, ${year})
    on conflict (plant_id) do nothing
  `;
  await sql`
    update plant_counters c
    set
      order_year = ${year},
      next_order = case
        when c.order_year = ${year} then greatest(
          c.next_order,
          coalesce((select max(internal_no) from orders o where o.plant_id = c.plant_id and o.order_code like ${prefix}), 0) + 1
        )
        else coalesce((select max(internal_no) from orders o where o.plant_id = c.plant_id and o.order_code like ${prefix}), 0) + 1
      end,
      next_job = greatest(
        c.next_job,
        coalesce((select max(job_no::int) from orders o where o.plant_id = c.plant_id and o.job_no ~ '^[0-9]{1,9}$'), 0) + 1
      )
    where c.plant_id = ${plantId}
  `;
  const orders = await sql<{ n: number }>`
    update plant_counters set next_order = next_order + 1
    where plant_id = ${plantId}
    returning (next_order - 1) as n
  `;
  const jobs = await sql<{ n: number }>`
    update plant_counters set next_job = next_job + 1
    where plant_id = ${plantId}
    returning (next_job - 1) as n
  `;
  const orderSeq = Number(orders[0]?.n);
  const jobSeq = Number(jobs[0]?.n);
  if (!orderSeq || !jobSeq) throw new QuoteError("לא הצלחתי למספר את ההזמנה");
  return { orderSeq, jobSeq };
}

/** טיוטה / נשלחה / הפכה להזמנה (order_id) */
/** agent = נשלחה לסוכן בלבד (בעלים 18.11: "נשלחה לסוכן אך עדיין ממתינה כטיוטה"); ללקוח עוד לא, ועדיין נערכת במקום כמו טיוטה */
/** superseded = גרסה קודמת: טיוטה / נשלחה לסוכן שנפתחה אחריה גרסה חדשה בשמירה (CTO 23.11). לא נערכת במקום */
export type QuoteStatus = "draft" | "agent" | "sent" | "order" | "cancelled" | "superseded";
/** שליחה / הפיכה להזמנה של גרסה קודמת נחסמות בשרת (CTO 23.11) */
export const SUPERSEDED_MSG = "גרסה קודמת — פתחו את הגרסה האחרונה";

export const QUOTE_STATUS: Record<QuoteStatus, string> = { draft: "טיוטה", agent: "נשלחה לסוכן", sent: "נשלחה", order: "הפכה להזמנה", cancelled: "בוטלה", superseded: "גרסה קודמת" };

export type QuoteCard = {
  id: string;
  quoteNo: string;
  customer: string;
  itemCode: string;
  description: string;
  total: number;
  unit: number;
  orderCode: string;
  createdAt: string;
  input: QuoteInput;
  status: QuoteStatus;
  /** גרסה (1, 2...) ומזהה ההצעה הראשונה בשרשרת הגרסאות */
  version: number;
  rootId: string;
  sentAt: string;
  sentTo: string;
  sentBy: string;
  contactId: string;
  updatedAt: string;
  /** המחירון שההצעה נשלחה איתו (null = טיוטה: המחירון הנוכחי) */
  book: QuoteRuleView | null;
  /** היום האחרון בתוקף (YYYY-MM-DD) מהיום שנשלחה ללקוח, "" — לא נשלחה (rules/quote-expiry.ts) */
  validUntil: string;
  /** נשלחה, לא הפכה להזמנה, והתוקף עבר. מחושב, לא נשמר */
  expired: boolean;
};

type QuoteRow = {
  id: string;
  quote_no: string;
  customer: string;
  item_code: string;
  description: string;
  payload: string;
  total: number;
  unit_price: number;
  order_id: string | null;
  order_code: string | null;
  created_at: string;
  status: string;
  version: number;
  root_id: string | null;
  sent_at: string | null;
  sent_to: string;
  sent_by: string;
  contact_id: string;
  updated_at: string;
};

const QUOTE_COLS = `q.id, q.quote_no, q.customer, q.item_code, q.description, q.payload, q.total, q.unit_price, q.order_id,
  o.order_code, q.created_at::text as created_at, q.status, q.version, q.root_id, q.sent_at::text as sent_at, q.sent_to, q.sent_by,
  q.contact_id, q.updated_at::text as updated_at`;

function toCard(row: QuoteRow): QuoteCard {
  // הצעה אחת עם payload פגום לא צריכה להפיל את כל הרשימה
  let payload: unknown = null;
  try {
    payload = JSON.parse(row.payload);
  } catch {
    payload = null;
  }
  const input = asInput(payload);
  const book = frozenBook(payload);
  const status: QuoteStatus = row.order_id ? "order" : row.status === "sent" ? "sent" : row.status === "agent" ? "agent" : row.status === "cancelled" ? "cancelled" : row.status === "superseded" ? "superseded" : "draft";
  const validUntil = status === "sent" || status === "order" ? quoteValidUntil(row.sent_at ?? "", book?.quoteValidDays) : "";
  // הצעה ישנה: מחיר ליחידה נשמר רק בטבלה — הופך למחיר המכירה של המדרגה הראשונה
  if (!input.sale.length && Number(row.unit_price) > 0) input.sale = [Number(row.unit_price)];
  return {
    id: row.id,
    quoteNo: row.quote_no,
    customer: row.customer,
    itemCode: row.item_code,
    description: row.description,
    total: Number(row.total),
    unit: Number(row.unit_price),
    orderCode: row.order_code ?? "",
    createdAt: row.created_at,
    input,
    status,
    version: Number(row.version) || 1,
    rootId: row.root_id || row.id,
    sentAt: row.sent_at ?? "",
    sentTo: row.sent_to ?? "",
    sentBy: row.sent_by ?? "",
    contactId: row.contact_id ?? "",
    updatedAt: row.updated_at,
    book,
    validUntil,
    expired: quoteExpired({ status, sentAt: row.sent_at ?? "", validDays: book?.quoteValidDays }, israelYmd()),
  };
}

/** כל ההצעות (בלי חיתוך ל־40), החדשות קודם. להעתקה מהצעה במסך הפתיחה */
export const listQuotes = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<QuoteCard[]>> => {
    return settle(async () => {
      // מסכי הליבה (פתיחה, שחרור, סידור על הגיליון) שואלים כדי להציע "העתקה מהצעה": מודול כבוי = אין הצעות, בלי שגיאה
      const who = await requireMember(context.userId);
      if (!moduleActive(who, "quotes")) return [];
      const member = await quoteMember(context.userId, ["sales", "production", "admin", "prepress"]);
      const sql = await getSql();
      const rows = await sql.query<QuoteRow>(
        `select ${QUOTE_COLS} from quotes q left join orders o on o.id = q.order_id where q.plant_id = $1 and ${MINE("$2")} order by q.created_at desc limit 5000`,
        [member.plantId, agentScope(member)],
      );
      return rows.map(toCard);
    });
  });

export const QUOTE_PAGE = 100;

/**
 * רשימת ההצעות במסך הצעת המחיר: הגרסה האחרונה של כל הצעה. חיפוש לפי מספר, לקוח, מק״ט, תיאור ותאריך
 * (11.10.2026, 11.10 או 2026-10-11); סטטוס; עמודים של 100 — לא חתוך.
 */
export const searchQuotes = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const status = str(o.status, 10);
    return { q: str(o.q, 80), status: status === "draft" || status === "agent" || status === "sent" || status === "order" || status === "cancelled" ? status : "", offset: Math.max(0, Math.floor(num(o.offset))) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ rows: QuoteCard[]; total: number }>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      const plantId = member.plantId;
      const sql = await getSql();
      const like = likePattern(data.q);
      const rows = await sql.query<QuoteRow & { total: number }>(
        `
        select ${QUOTE_COLS}, count(*) over () as total
        from quotes q left join orders o on o.id = q.order_id
        where q.plant_id = $1
          and q.version = (select max(v.version) from quotes v where v.plant_id = q.plant_id and coalesce(v.root_id, v.id) = coalesce(q.root_id, q.id))
          and ($2 = '' or q.quote_no ilike $3 or q.customer ilike $3 or q.item_code ilike $3 or q.description ilike $3
               or to_char(q.created_at at time zone 'Asia/Jerusalem', 'DD.MM.YYYY') ilike $3
               or to_char(q.created_at at time zone 'Asia/Jerusalem', 'YYYY-MM-DD') ilike $3
               or exists (select 1 from quotes v where v.plant_id = q.plant_id and coalesce(v.root_id, v.id) = coalesce(q.root_id, q.id) and v.quote_no ilike $3))
          and ($4 = ''
               or ($4 = 'order' and q.order_id is not null)
               or ($4 = 'sent' and q.order_id is null and q.status = 'sent')
               or ($4 = 'draft' and q.order_id is null and q.status not in ('sent', 'cancelled', 'agent', 'superseded'))
               or ($4 = 'agent' and q.order_id is null and q.status = 'agent')
               or ($4 = 'cancelled' and q.order_id is null and q.status = 'cancelled'))
          and ${MINE("$6")}
        order by greatest(q.updated_at, coalesce(q.sent_at, q.updated_at)) desc, q.quote_no desc
        limit ${QUOTE_PAGE} offset $5
        `,
        [plantId, data.q, like, data.status, data.offset, agentScope(member)],
      );
      return { rows: rows.map(toCard), total: Number(rows[0]?.total ?? 0) };
    });
  });

/** הצעה אחת עם כל הגרסאות שלה (לבחירת גרסה במסמך) */
export const getQuote = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ quote: QuoteCard; versions: QuoteCard[] }>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      const plantId = member.plantId;
      const sql = await getSql();
      const rows = await sql.query<QuoteRow>(`select ${QUOTE_COLS} from quotes q left join orders o on o.id = q.order_id where q.id = $1 and q.plant_id = $2 and ${MINE("$3")}`, [id, plantId, agentScope(member)]);
      if (!rows[0]) throw new QuoteError("ההצעה לא נמצאה");
      const quote = toCard(rows[0]);
      const versions = await sql.query<QuoteRow>(
        `select ${QUOTE_COLS} from quotes q left join orders o on o.id = q.order_id
         where q.plant_id = $1 and coalesce(q.root_id, q.id) = $2 order by q.version`,
        [plantId, quote.rootId],
      );
      return { quote, versions: versions.map(toCard) };
    });
  });

/**
 * שמירת הצעה. בלי id — הצעה חדשה (מספר חדש). טיוטה — נשמרת במקום, באותו מספר.
 * הצעה שנשלחה או שהפכה להזמנה לא נדרסת: נשמרת גרסה חדשה (26/Q00012-2), וההצעה שהלקוח קיבל נשארת כמו שהייתה.
 * מקבל גם QuoteInput ישירות (בלי id), כמו קודם.
 */
export const saveQuote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const wrapped = o.input && typeof o.input === "object";
    return { id: wrapped ? str(o.id, 80) : "", contactId: wrapped ? str(o.contactId, 80) : "", input: asInput(wrapped ? o.input : input) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data: { id, contactId, input: data }, context }): Promise<Result<{ id: string; quoteNo: string; version: number; newVersion: boolean }>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      const plantId = member.plantId;
      if (id) {
        const mine = await (await getSql()).query<{ n: number }>(`select count(*)::int as n from quotes q where q.id = $1 and q.plant_id = $2 and ${MINE("$3")}`, [id, plantId, agentScope(member)]);
        if (!Number(mine[0]?.n)) throw new QuoteError("ההצעה לא נמצאה");
      }
      if (!data.customer) throw new QuoteError("חסר שם לקוח");
      // הסוכן שחותם על ההצעה: רק סוכן במפעל (sales-agents)
      if (data.agentId && !(await salesAgents(await getSql(), plantId)).some((a) => a.userId === data.agentId)) {
        throw new QuoteError("הסוכן שנבחר אינו סוכן במפעל");
      }
      if (data.qty <= 0 || !data.tiers.length) throw new QuoteError("חסרה כמות");
      if (data.tiers.length > MAX_TIERS) throw new QuoteError(`עד ${MAX_TIERS} כמויות בהצעה`);
      if (data.sheetW <= 0 || data.sheetL <= 0 || data.gsm <= 0) {
        throw new QuoteError("חסרים מידות גיליון או משקל נייר. בלעדיהם מחיר הנייר, האריזה וההובלה יוצאים אפס");
      }
      // פריטים נוספים (בעלים 18.11): לשונית בלי תיאור ובלי מק״ט לא נשמרת (נפתחת עם ברירות המחדל); פריט עם שם — אותן בדיקות כמו הראשון
      data.more = data.more.filter((item) => item.description.trim() || item.itemCode.trim());
      data.more.forEach((item, i) => {
        const n = i + 2;
        if (item.qty <= 0 || !item.tiers.length) throw new QuoteError(`פריט ${n}: חסרה כמות`);
        if (item.sheetW <= 0 || item.sheetL <= 0 || item.gsm <= 0) throw new QuoteError(`פריט ${n}: חסרים מידות גיליון או משקל נייר`);
      });
      const priced = calcQuote(data, await plantRules(plantId), await dieInStoreOf(plantId, data.dot));
      const sql = await getSql();
      for (const item of data.more) {
        if (item.newItem && !item.itemCode.trim()) {
          item.itemCode = (await createItemCore(sql, member, { description: item.description, customer: data.customer, customerCode: item.customerCode, dot: item.dot, status: "prospect", origin: "quote" })).code;
        }
      }
      // עבודה חדשה (בעלים 25.10.2026): פריט חדש GL-xxxxx בסטטוס "חדש · מהצעה" — פעם אחת; אחר כך המק״ט שמור בהצעה.
      // לקוח שלא נקלט — נדחה (קודם קליטת לקוח), תיאור חסר — נדחה
      if (data.newItem && !data.itemCode.trim()) {
        data.itemCode = (await createItemCore(sql, member, { description: data.description, customer: data.customer, customerCode: data.customerCode, dot: data.dot, status: "prospect", origin: "quote" })).code;
      }
      if (id) {
        const cur = (await sql<{ id: string; quote_no: string; status: string; order_id: string | null; version: number; root_id: string | null; stale: boolean; same: boolean }>`
          select id, quote_no, status, order_id, version, root_id,
                 updated_at < now() - make_interval(mins => ${VERSION_GAP_MIN}) as stale, payload::jsonb = ${JSON.stringify(data)}::jsonb as same
          from quotes where id = ${id} and plant_id = ${plantId}
        `)[0];
        if (!cur) throw new QuoteError("ההצעה לא נמצאה");
        if (cur.status === "cancelled") throw new QuoteError("ההצעה בוטלה. קודם מחזירים אותה");
        // גרסה לפי השמירות (בעלים 22.11: "בכל שמירה (אחרי זמן משמעותי) תנהל גרסאות"): שמירה עם שינוי אחרי VERSION_GAP_MIN דקות — גרסה חדשה
        if (cur.status !== "sent" && cur.status !== "superseded" && !cur.order_id && (cur.same || !cur.stale)) {
          await sql`
            update quotes set customer = ${data.customer}, item_code = ${data.itemCode}, description = ${data.description},
                   payload = ${JSON.stringify(data)}, total = ${priced.total}, unit_price = ${priced.unit},
                   contact_id = ${contactId}, updated_at = now()
            where id = ${cur.id} and plant_id = ${plantId}
          `;
          return { id: cur.id, quoteNo: cur.quote_no, version: Number(cur.version) || 1, newVersion: false };
        }
        // נשלחה / הפכה להזמנה: גרסה חדשה באותו שרשור
        const root = cur.root_id || cur.id;
        const head = (await sql<{ quote_no: string; top: number }>`
          select (select quote_no from quotes where id = ${root}) as quote_no,
                 (select max(version) from quotes where plant_id = ${plantId} and coalesce(root_id, id) = ${root}) as top
        `)[0];
        const version = Number(head?.top ?? 1) + 1;
        const quoteNo = `${head?.quote_no ?? cur.quote_no}-${version}`;
        const newId = crypto.randomUUID();
        await sql`
          insert into quotes (id, plant_id, quote_no, customer, item_code, description, payload, total, unit_price, status, version, root_id, contact_id, created_by)
          values (${newId}, ${plantId}, ${quoteNo}, ${data.customer}, ${data.itemCode}, ${data.description},
                  ${JSON.stringify(data)}, ${priced.total}, ${priced.unit}, 'draft', ${version}, ${root}, ${contactId}, ${member.userId})
        `;
        // הגרסה הקודמת, אם עוד טיוטה / נשלחה לסוכן — "גרסה קודמת" (CTO 23.11); נשלחה ללקוח / הזמנה נשארות כמו שהן
        await sql`update quotes set status = 'superseded', updated_at = now() where id = ${cur.id} and plant_id = ${plantId} and status in ('draft', 'agent') and order_id is null`;
        return { id: newId, quoteNo, version, newVersion: true };
      }
      const fresh = await insertQuote(plantId, member.userId, data, priced, contactId);
      return { id: fresh.id, quoteNo: fresh.quoteNo, version: 1, newVersion: false };
    });
  });

/**
 * "+ הצעה חדשה" (בעלים 26.10.2026: "לאחר לחיצה על הצעה חדשה דף ההצעות יעלם, ההצעה תיהיה מיד טיוטה"): ההצעה נפתחת מיד
 * כטיוטה עם מספר. טיוטה ריקה שלך שעוד לא נגעו בה (בלי לקוח, מק״ט ותיאור) — נפתחת שוב, ולא עוד אחת.
 */
export const startQuote = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ id: string; quoteNo: string; reused: boolean }>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      const sql = await getSql();
      const empty = (await sql<{ id: string; quote_no: string }>`
        select id, quote_no from quotes
        where plant_id = ${member.plantId} and created_by = ${member.userId} and status = 'draft' and order_id is null
          and customer = '' and item_code = '' and description = ''
        order by created_at desc limit 1
      `)[0];
      if (empty) return { id: empty.id, quoteNo: empty.quote_no, reused: true };
      const rules = await plantRules(member.plantId);
      const input = newQuoteInput(rules.waste);
      const fresh = await insertQuote(member.plantId, member.userId, input, calcQuote(input, rules, null));
      return { ...fresh, reused: false };
    });
  });

/** הצעה חדשה במספר הבא (YY/Q00012) — saveQuote, וגם "Price a pack" של מפעל ניסיון (api/trial.ts) */
export async function insertQuote(plantId: string, userId: string, data: QuoteInput, priced: Pick<QuoteCalc, "total" | "unit">, contactId = ""): Promise<{ id: string; quoteNo: string }> {
  const seq = await nextQuoteNo(plantId);
  const yy = String(new Date().getFullYear() % 100).padStart(2, "0");
  const quoteNo = `${yy}/Q${String(seq).padStart(5, "0")}`;
  const newId = crypto.randomUUID();
  const sql = await getSql();
  await sql`
    insert into quotes (id, plant_id, quote_no, customer, item_code, description, payload, total, unit_price, contact_id, created_by)
    values (
      ${newId}, ${plantId}, ${quoteNo}, ${data.customer}, ${data.itemCode}, ${data.description},
      ${JSON.stringify(data)}, ${priced.total}, ${priced.unit}, ${contactId}, ${userId}
    )
  `;
  return { id: newId, quoteNo };
}

/* ───────────── אנשי קשר ───────────── */

/** agent: מייל הסוכן של הלקוח — נמען נוסף בלבד, לא איש הקשר שהמכתב פונה אליו */
export type QuoteContact = { id: string; name: string; role: string; email: string; fromCard: boolean; agent?: boolean; phone?: string };

const EMAIL = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/;

/** אנשי הקשר של לקוח: מה שנוסף כאן, ואיש הקשר מכרטיס הלקוח (אם יש לו מייל ועוד לא ברשימה) */
export const listContacts = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 200))
  .middleware([authMiddleware])
  .handler(async ({ data: customer, context }): Promise<Result<QuoteContact[]>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      if (!customer) return [];
      const sql = await getSql();
      const rows = await sql<{ id: string; name: string; role: string; email: string; phone: string }>`
        select id, name, role, email, phone from customer_contacts where plant_id = ${plantId} and customer = ${customer} order by created_at
      `;
      const out: QuoteContact[] = rows.map((r) => ({ ...r, fromCard: false }));
      const card = (await sql<{ id: string; contact: string; email: string; phone: string }>`
        select id, contact, email, phone from customers where plant_id = ${plantId} and name = ${customer} limit 1
      `)[0];
      if (card?.email && !out.some((c) => c.email.toLowerCase() === card.email.toLowerCase())) {
        out.unshift({ id: `card:${card.id}`, name: card.contact || card.email, role: "מכרטיס הלקוח", email: card.email, fromCard: true, phone: card.phone });
      }
      // הסוכן של הלקוח (בעלים 12.11: "מייל של הסוכן יהיה אופציה לכל לקוחותיו"): המייל מהחשבון שלו.
      // מי שנכנס בשם משתמש אין לו מייל אמיתי (workerEmail), ולכן לא מוצע
      const agent = (await sql<{ user_id: string; name: string; email: string; phone: string; username: string | null; contact_email: string }>`
        select m.user_id, m.display_name as name, u.email, m.phone, m.username, m.contact_email
        from customers c
        join members m on m.user_id = c.agent_user_id and m.plant_id = c.plant_id
        join "user" u on u.id = m.user_id
        where c.plant_id = ${plantId} and c.name = ${customer}
        limit 1
      `)[0];
      const agentMail = agent ? agentEmailOf({ contactEmail: agent.contact_email, accountEmail: agent.email, username: agent.username }) : "";
      if (agent && agentMail && !out.some((c) => c.email.toLowerCase() === agentMail)) {
        out.push({ id: `agent:${agent.user_id}`, name: agent.name || agentMail, role: "הסוכן", email: agentMail, fromCard: false, agent: true, phone: agent.phone });
      }
      return out;
    });
  });

/** המחירון והתנאים של ההצעה לפני שליחה ללקוח (מייל, בוט או וואטסאפ): אותן בדיקות בכל ערוץ. מחזיר את ה־payload והקלט */
async function assertReadyToSend(plantId: string, customer: string, rawPayload: string): Promise<{ payload: Record<string, unknown>; input: QuoteInput; book: QuoteRuleView }> {
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(rawPayload) as Record<string, unknown>;
  } catch {
    payload = {};
  }
  // המחירון של ההצעה: מה שנשלח קודם (אם כבר נשלחה), אחרת המחירון הנוכחי — והוא נשמר עליה מעכשיו
  const book = frozenBook(payload) ?? (await plantRules(plantId));
  const input = asInput(payload);
  const notReady = readyForCustomer(calcQuote(input, book, await dieInStoreOf(plantId, input.dot)));
  if (notReady) throw new QuoteError(`אי אפשר לשלוח: ${notReady}`);
  // תנאי תשלום: מההצעה, אחרת מכרטיס הלקוח; לקוח חדש בלי בחירה — לא נשלח
  if (!quoteTerms(input.paymentTerms, await cardTerms(plantId, customer))) {
    throw new QuoteError("אי אפשר לשלוח: חסרים תנאי תשלום — לקוח בלי תנאים בכרטיס: בוחרים בהצעה");
  }
  return { payload, input, book };
}

/**
 * הכלל האחד לסטטוס אחרי שליחה — מייל, בוט וואטסאפ וכפתור wa.me (the owner 7.12: "ההצעה נשלחה לסוכן אך נראית עדיין כטיוטה"):
 * נשלחה לנמען לקוח (בכל ערוץ) = "נשלחה" עם sent_at / sent_to / sent_by והמחירון המוקפא; נשלחה לסוכן בלבד = "נשלחה לסוכן", ורק לטיוטה.
 * אף פעם לא מורידים: "נשלחה" נשארת "נשלחה" בשליחה נוספת לסוכן, וביטול / גרסה קודמת לא משתנים. append: שליחה נוספת לאותה הצעה
 * (וואטסאפ אחרי מייל) מוסיפה ל־sent_to ולא דורסת. מחזיר את זמן השליחה ללקוח ("" כשלסוכן בלבד).
 */
export async function markQuoteSent(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, quoteId: string, o: { toCustomer: boolean; sentTo: string; sentBy: string; contactId?: string; append?: boolean }): Promise<string> {
  if (!o.toCustomer) {
    await sql`update quotes set status = 'agent', updated_at = now() where id = ${quoteId} and plant_id = ${plantId} and status = 'draft' and order_id is null`;
    return "";
  }
  const row = (await sql<{ payload: string }>`select payload from quotes where id = ${quoteId} and plant_id = ${plantId}`)[0];
  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(row?.payload ?? "{}") as Record<string, unknown>;
  } catch {
    payload = {};
  }
  const book = frozenBook(payload) ?? (await plantRules(plantId));
  const done = (await sql<{ sent_at: string }>`
    update quotes set status = 'sent', sent_at = now(), sent_by = ${o.sentBy},
           sent_to = case when ${o.append === true} and status = 'sent' and sent_to <> '' then sent_to || ', ' || ${o.sentTo} else ${o.sentTo} end,
           payload = ${JSON.stringify({ ...payload, book })},
           contact_id = case when ${o.contactId ?? ""} = '' then contact_id else ${o.contactId ?? ""} end
    where id = ${quoteId} and plant_id = ${plantId} and status not in ('cancelled', 'superseded')
    returning sent_at::text as sent_at
  `)[0];
  return done?.sent_at ?? "";
}

/** פתיחת וואטסאפ מההצעה נרשמת ביומן הפעולות כמו שליחת מייל (לא שולחת כלום): מי, איזו הצעה, ל־4 ספרות אחרונות */
export const logQuoteWa = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { id: str(o.id, 80), tail: str(o.tail, 4).replace(/\D/g, ""), toAgent: o.toAgent === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<true>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      const sql = await getSql();
      const q = (await sql.query<{ quote_no: string; status: string; customer: string; payload: string }>(`select quote_no, status, customer, payload from quotes q where id = $1 and plant_id = $2 and ${MINE("$3")}`, [data.id, member.plantId, agentScope(member)]))[0];
      if (!q) throw new QuoteError("ההצעה לא נמצאה");
      if (q.status === "cancelled") throw new QuoteError("ההצעה בוטלה. קודם מחזירים אותה");
      if (q.status === "superseded") throw new QuoteError(SUPERSEDED_MSG);
      // wa.me: האדם לחץ "שלח" והוואטסאפ נפתח עם ההודעה — נחשב נשלחה, כמו במייל (החלטה: ההודעה מוכנה, השליחה בידי האדם; אותו כלל לכל ערוץ)
      if (!data.toAgent) await assertReadyToSend(member.plantId, q.customer, q.payload);
      await markQuoteSent(sql, member.plantId, data.id, { toCustomer: !data.toAgent, sentTo: `וואטסאפ …${data.tail}`, sentBy: member.displayName || "מכירות", append: true });
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      await logUserAction(sql, member, "quote.wa-open", { quoteNo: q.quote_no, tail: data.tail, toAgent: data.toAgent }, [data.id]);
      return true as const;
    });
  });

/** האם בוט הוואטסאפ של המפעל דולק — החלון פותח טאב wa.me מראש רק כשהבוט כבוי (אחרת הטאב נשאר ריק) */
export const quoteWaBotOn = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 10))
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ enabled: boolean }>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      const { waSettingsOf } = await import("@/lib/mes/wa-sign.server");
      return { enabled: (await waSettingsOf(await getSql(), member.plantId)).enabled };
    });
  });

/**
 * שליחת ההצעה ללקוח דרך בוט הוואטסאפ של המפעל (the owner 6.12: "שליחה ללקוח דרך הבוט"). רק בלחיצה על "שליחה" בחלון, אף פעם לא אוטומטית.
 * אותו תור ואותו worker כמו חתימת תעודות (meal_wa_jobs) ואותו מתג מפעל (wa_sign_settings.enabled): כבוי — לא נוצרת משימה, והמסך חוזר ל־wa.me.
 * ההודעה = הנוסח האישי + ה־PDF (send_file, קובץ ב־Blob). אין Blob — לא שולחים (wa.me). ביומן רק 4 ספרות אחרונות.
 */
export const sendQuoteWaBot = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { id: str(o.id, 80), phone: str(o.phone, 40), pdf: typeof o.pdf === "string" ? o.pdf.slice(0, 6_000_000) : "", message: str(o.message, 1000), toAgent: o.toAgent === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ state: "queued" | "dry" | "off" | "nofile"; tail: string }>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      const { waMobile, phoneTail, waChat } = await import("@/lib/mes/rules/wa-sign");
      const { quoteWaText, quoteWaJobIdem } = await import("@/lib/mes/rules/quote-wa");
      const mobile = waMobile(data.phone);
      if (!mobile) throw new QuoteError("אין מספר נייד תקין (05X…)");
      if (!data.pdf) throw new QuoteError("חסר מכתב ההצעה (PDF)");
      const sql = await getSql();
      const q = (await sql.query<{ id: string; status: string; quote_no: string; customer: string; payload: string }>(
        `select id, status, quote_no, customer, payload from quotes q where id = $1 and plant_id = $2 and ${MINE("$3")}`,
        [data.id, member.plantId, agentScope(member)],
      ))[0];
      if (!q) throw new QuoteError("ההצעה לא נמצאה");
      if (q.status === "cancelled") throw new QuoteError("ההצעה בוטלה. קודם מחזירים אותה");
      if (q.status === "superseded") throw new QuoteError(SUPERSEDED_MSG);
      if (!data.toAgent) await assertReadyToSend(member.plantId, q.customer, q.payload);
      const { waSettingsOf } = await import("@/lib/mes/wa-sign.server");
      const s = await waSettingsOf(sql, member.plantId);
      const tail = phoneTail(mobile);
      if (!s.enabled) return { state: "off" as const, tail };
      const { saveBytes } = await import("@/lib/mes/files/blob.server");
      const ref = await saveBytes(member.plantId, "quote-wa", Buffer.from(data.pdf, "base64"), "application/pdf");
      if (!ref) return { state: "nofile" as const, tail };
      const signer = member.displayName || "מכירות";
      const body = quoteWaText({ quoteNo: q.quote_no, customer: q.customer, signer, toAgent: data.toAgent, message: data.message });
      await sql`
        insert into meal_wa_jobs (id, plant_id, kind, chat, body, file_kind, file_ref, idem, dry_run, created_at)
        values (${crypto.randomUUID()}, ${member.plantId}, 'send_file', ${waChat(mobile)}, ${body}, 'quote_pdf', ${ref}, ${quoteWaJobIdem(q.id, tail, Date.now())}, ${s.dryRun}, now())
        on conflict (plant_id, idem) do nothing
      `;
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      await logUserAction(sql, member, "quote.wa-bot", { quoteNo: q.quote_no, tail, toAgent: data.toAgent, dryRun: s.dryRun }, [q.id]);
      // ניסיון (dry run) לא שולח כלום — הסטטוס לא משתנה; שליחה אמיתית לתור = נשלחה
      if (!s.dryRun) await markQuoteSent(sql, member.plantId, q.id, { toCustomer: !data.toAgent, sentTo: `וואטסאפ …${tail}`, sentBy: member.displayName || "מכירות", append: true });
      return { state: s.dryRun ? ("dry" as const) : ("queued" as const), tail };
    });
  });

export const addContact = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { customer: str(o.customer, 200), name: str(o.name, 120), role: str(o.role, 120), email: str(o.email, 200).toLowerCase(), phone: str(o.phone, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<QuoteContact>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      if (!data.customer) throw new QuoteError("קודם בוחרים לקוח");
      if (!data.name) throw new QuoteError("חסר שם איש הקשר");
      if (!EMAIL.test(data.email)) throw new QuoteError("חסר מייל תקין לאיש הקשר");
      const sql = await getSql();
      const id = crypto.randomUUID();
      await sql`
        insert into customer_contacts (id, plant_id, customer, name, role, email, phone)
        values (${id}, ${plantId}, ${data.customer}, ${data.name}, ${data.role}, ${data.email}, ${data.phone})
      `;
      return { id, name: data.name, role: data.role, email: data.email, fromCard: false, phone: data.phone };
    });
  });

/**
 * עריכת איש קשר (בעלים 17.11: "לעריכת איש קשר קיים (אפילו אם מכרטיס הלקוח)"): שם, תפקיד ומייל. card:<id> — איש הקשר
 * והמייל בכרטיס הלקוח עצמו. הסוכן לא נערך כאן (המייל מהחשבון שלו)
 */
export const updateContact = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { id: str(o.id, 80), name: str(o.name, 120), role: str(o.role, 120), email: str(o.email, 200).toLowerCase(), phone: str(o.phone, 40) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<QuoteContact>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      if (!data.id || data.id.startsWith("agent:")) throw new QuoteError("את המייל של הסוכן משנים בחשבון שלו");
      if (!data.name) throw new QuoteError("חסר שם איש הקשר");
      if (!EMAIL.test(data.email)) throw new QuoteError("חסר מייל תקין לאיש הקשר");
      const sql = await getSql();
      if (data.id.startsWith("card:")) {
        const done = await sql<{ id: string }>`
          update customers set contact = ${data.name}, email = ${data.email}, phone = ${data.phone}
          where id = ${data.id.slice(5)} and plant_id = ${plantId}
          returning id
        `;
        if (!done[0]) throw new QuoteError("כרטיס הלקוח לא נמצא");
        return { id: data.id, name: data.name, role: "מכרטיס הלקוח", email: data.email, fromCard: true, phone: data.phone };
      }
      const done = await sql<{ id: string }>`
        update customer_contacts set name = ${data.name}, role = ${data.role}, email = ${data.email}, phone = ${data.phone}
        where id = ${data.id} and plant_id = ${plantId}
        returning id
      `;
      if (!done[0]) throw new QuoteError("איש הקשר לא נמצא");
      return { id: data.id, name: data.name, role: data.role, email: data.email, fromCard: false, phone: data.phone };
    });
  });

/** הסרת איש קשר שנוסף בהצעות (בעלים 17.11). איש הקשר מכרטיס הלקוח נערך, לא מוסר; הצעות שכבר נשלחו אליו לא משתנות */
export const removeContact = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ ok: true }>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      if (!id || id.startsWith("card:") || id.startsWith("agent:")) throw new QuoteError("איש הקשר מכרטיס הלקוח והסוכן לא מוסרים כאן — אפשר לערוך");
      const sql = await getSql();
      const done = await sql<{ id: string }>`delete from customer_contacts where id = ${id} and plant_id = ${plantId} returning id`;
      if (!done[0]) throw new QuoteError("איש הקשר לא נמצא");
      return { ok: true as const };
    });
  });

/** הסוכנים במפעל לבחירת הסוכן של ההצעה, והסוכן בכרטיס הלקוח (ברירת המחדל) */
export const quoteAgents = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 200))
  .middleware([authMiddleware])
  .handler(async ({ data: customer, context }): Promise<Result<{ agents: { userId: string; name: string }[]; customerAgent: string }>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      const sql = await getSql();
      const agents = (await salesAgents(sql, plantId)).map((a) => ({ userId: a.userId, name: a.name }));
      const card = customer ? (await sql<{ agent_user_id: string | null }>`select agent_user_id from customers where plant_id = ${plantId} and name = ${customer} limit 1`)[0] : undefined;
      const own = card?.agent_user_id ?? "";
      return { agents, customerAgent: agents.some((a) => a.userId === own) ? own : "" };
    });
  });

/* ───────────── שליחה מ־Gmail ───────────── */

/**
 * שליחת ההצעה מתיבת ה־Gmail של המפעל: נושא = מספר ההצעה ושם הלקוח, גוף קצר, המכתב מצורף כ־PDF, החתימה — המנהל ששלח.
 * אחרי שליחה מוצלחת: "נשלחה", עם התאריך, הנמענים והשולח. כשל — ההצעה נשארת כמו שהייתה, והשגיאה חוזרת למסך.
 */
/**
 * ביטול הצעה (בעלים, 1.11.2026): כל הגרסאות שלה, והיא נשארת ברשימה עם המספר וההיסטוריה. הפיכה להזמנה לא מתבטלת כאן.
 * undo מחזיר: מה שנשלח — "נשלחה", השאר טיוטה.
 */
export const cancelQuote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { id: str(o.id, 80), undo: o.undo === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      const sql = await getSql();
      const quote = (
        await sql.query<{ id: string; root_id: string | null }>(`select id, root_id from quotes q where id = $1 and plant_id = $2 and ${MINE("$3")}`, [data.id, member.plantId, agentScope(member)])
      )[0];
      if (!quote) throw new QuoteError("ההצעה לא נמצאה");
      const root = quote.root_id || quote.id;
      const ordered = await sql<{ n: number }>`select count(*)::int as n from quotes where plant_id = ${member.plantId} and coalesce(root_id, id) = ${root} and order_id is not null`;
      if (Number(ordered[0]?.n)) throw new QuoteError("ההצעה הפכה להזמנה. מבטלים את ההזמנה עצמה");
      if (data.undo) {
        await sql`update quotes set status = case when sent_at is not null then 'sent'
                                       when version < (select max(v.version) from quotes v where v.plant_id = quotes.plant_id and coalesce(v.root_id, v.id) = coalesce(quotes.root_id, quotes.id)) then 'superseded'
                                       else 'draft' end, updated_at = now() where plant_id = ${member.plantId} and coalesce(root_id, id) = ${root} and status = 'cancelled'`;
      } else {
        await sql`update quotes set status = 'cancelled', updated_at = now() where plant_id = ${member.plantId} and coalesce(root_id, id) = ${root}`;
      }
      return true;
    });
  });

/**
 * מילוי פרטי הסוכן מחלון השליחה (the owner 7.12): נשמר ברשומת הסוכן (members.phone / members.contact_email), לא בהצעה — תופס לכל ההצעות ולכל מקום באתר.
 * ההרשאה כמו שליחת הצעה (מנהל מכירות) והגדרת טלפון לסוכן (setAgentPhone: מנהל); הבוט — רק כשהשדה ריק. הנייד נבדק כנייד ישראלי, המייל כמייל.
 */
export const setQuoteAgentContact = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { userId: str(o.userId, 80), email: str(o.email, 200).trim().toLowerCase(), phone: str(o.phone, 30).replace(/[^0-9+\-\s]/g, "").trim() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<QuoteAgentContact>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      if (!data.email && !data.phone) throw new QuoteError("כותבים מייל או נייד");
      if (data.email && !EMAIL.test(data.email)) throw new QuoteError(`כתובת לא תקינה: ${data.email}`);
      if (data.phone) {
        const { waMobile } = await import("@/lib/mes/rules/wa-sign");
        if (!waMobile(data.phone)) throw new QuoteError("אין מספר נייד תקין (05X…)");
      }
      const sql = await getSql();
      if (!(await salesAgents(sql, member.plantId)).some((a) => a.userId === data.userId)) throw new QuoteError("הסוכן שנבחר אינו סוכן במפעל");
      const { logUserAction, isBot } = await import("@/lib/mes/delivery-actions.server").then((m) => ({ logUserAction: m.logUserAction, isBot: m.isBot }));
      const cur = (await sql<{ phone: string; contact_email: string }>`select phone, contact_email from members where user_id = ${data.userId} and plant_id = ${member.plantId}`)[0];
      if (isBot(member) && ((data.phone && cur?.phone.trim()) || (data.email && cur?.contact_email.trim()))) throw new QuoteError("כבר יש פרטים לסוכן; שינוי — רק אדם");
      await sql`
        update members set phone = case when ${data.phone} = '' then phone else ${data.phone} end,
                           contact_email = case when ${data.email} = '' then contact_email else ${data.email} end
        where user_id = ${data.userId} and plant_id = ${member.plantId}
      `;
      await logUserAction(sql, member, "quote.agent-contact", { agentId: data.userId, email: !!data.email, phone: !!data.phone });
      const row = (await sql<{ user_id: string; name: string; email: string; phone: string; username: string | null; contact_email: string }>`
        select m.user_id, m.display_name as name, u.email, m.phone, m.username, m.contact_email
        from members m join "user" u on u.id = m.user_id where m.user_id = ${data.userId} and m.plant_id = ${member.plantId}
      `)[0]!;
      return { userId: row.user_id, name: row.name, email: agentEmailOf({ contactEmail: row.contact_email, accountEmail: row.email, username: row.username }), phone: row.phone.trim() };
    });
  });

/** סוכני המפעל עם המייל (מהחשבון) והנייד (members.phone) לחלון השליחה; מי שנכנס בשם משתמש — בלי מייל. אין שדה חדש */
export type QuoteAgentContact = { userId: string; name: string; email: string; phone: string };
export const quoteAgentContacts = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 10))
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<QuoteAgentContact[]>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      const sql = await getSql();
      const ids = new Set((await salesAgents(sql, plantId)).map((a) => a.userId));
      const rows = await sql<{ user_id: string; name: string; email: string; phone: string; username: string | null; contact_email: string }>`
        select m.user_id, m.display_name as name, u.email, m.phone, m.username, m.contact_email
        from members m join "user" u on u.id = m.user_id where m.plant_id = ${plantId} order by m.display_name
      `;
      return rows.filter((r) => ids.has(r.user_id)).map((r) => ({ userId: r.user_id, name: r.name, email: agentEmailOf({ contactEmail: r.contact_email, accountEmail: r.email, username: r.username }), phone: (r.phone ?? "").trim() }));
    });
  });

export const sendQuote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const to = Array.isArray(o.to) ? o.to.slice(0, 10).map((v) => str(v, 200).toLowerCase()).filter(Boolean) : [];
    return { id: str(o.id, 80), to: [...new Set(to)], contactId: str(o.contactId, 80), pdf: typeof o.pdf === "string" ? o.pdf.slice(0, 6_000_000) : "", toAgent: o.toAgent === true, agentId: str(o.agentId, 80), message: str(o.message, 1000).trim() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ sentAt: string; sentTo: string; sentBy: string }>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      // agentId (the owner 7.12): סוכן שנבחר בחלון השליחה — מהרשימה של סוכני המפעל, לא בהכרח הסוכן של ההצעה; לבד = "נשלחה לסוכן", יחד עם נמעני הלקוח = עותק לסוכן
      if (!data.to.length && !data.toAgent && !data.agentId) throw new QuoteError("לא נבחר נמען");
      const bad = data.to.find((a) => !EMAIL.test(a));
      if (bad) throw new QuoteError(`כתובת לא תקינה: ${bad}`);
      if (!data.pdf) throw new QuoteError("חסר מכתב ההצעה (PDF)");
      const sql = await getSql();
      const quote = (
        await sql.query<{ id: string; status: string; quote_no: string; customer: string; description: string; item_code: string; payload: string }>(
          `select id, status, quote_no, customer, description, item_code, payload from quotes q where id = $1 and plant_id = $2 and ${MINE("$3")}`,
          [data.id, member.plantId, agentScope(member)],
        )
      )[0];
      if (!quote) throw new QuoteError("ההצעה לא נמצאה");
      if (quote.status === "cancelled") throw new QuoteError("ההצעה בוטלה. קודם מחזירים אותה");
      if (quote.status === "superseded") throw new QuoteError(SUPERSEDED_MSG);
      const { payload, input } = await assertReadyToSend(member.plantId, quote.customer, quote.payload);
      const contact = data.contactId && !data.contactId.startsWith("card:")
        ? (await sql<{ name: string }>`select name from customer_contacts where id = ${data.contactId} and plant_id = ${member.plantId}`)[0]
        : undefined;
      const what = [quote.description, quote.item_code].filter(Boolean).join(" ");
      const signer = member.displayName || "מכירות";
      const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
      const agentId = data.agentId || (data.toAgent ? input.agentId : "");
      /** המייל של הסוכן מחשבונו; מי שנכנס בשם משתמש אין לו מייל אמיתי */
      const agentMail = async (): Promise<{ name: string; mail: string }> => {
        if (!agentId) throw new QuoteError("לא נבחר סוכן להצעה");
        if (!(await salesAgents(sql, member.plantId)).some((a) => a.userId === agentId)) throw new QuoteError("הסוכן שנבחר אינו סוכן במפעל");
        const agent = (await sql<{ name: string; email: string; username: string | null; contact_email: string }>`
          select m.display_name as name, u.email, m.username, m.contact_email
          from members m join "user" u on u.id = m.user_id
          where m.plant_id = ${member.plantId} and m.user_id = ${agentId}
        `)[0];
        if (!agent) throw new QuoteError("הסוכן של ההצעה לא נמצא במפעל");
        const mail = agentEmailOf({ contactEmail: agent.contact_email, accountEmail: agent.email, username: agent.username });
        if (!mail) throw new QuoteError(`לסוכן ${agent.name} אין מייל. ממלאים אותו בחלון השליחה`);
        return { name: agent.name, mail };
      };
      const sendToAgent = async (agent: { name: string; mail: string }, alsoCustomer: boolean) => {
        try {
          await sendPlantMail(member.plantId, {
            to: [agent.mail],
            subject: `הצעת מחיר ${quote.quote_no} · ${quote.customer} · לסוכן`,
            text: [
              `שלום ${agent.name},`,
              "",
              ...(data.message ? [data.message, ""] : []),
              `מצורפת הצעת מחיר ${quote.quote_no} ללקוח ${quote.customer}${what ? ` עבור ${what}` : ""}.`,
              alsoCustomer ? "ההצעה נשלחה גם ללקוח." : "ההצעה עוד לא נשלחה ללקוח.",
              "",
              signer,
            ].join("\n"),
            fromName: `${signer} · אות הזהב`,
            attachments: [{ filename: `הצעת מחיר ${quote.quote_no.replace(/\//g, "-")}.pdf`, content: Buffer.from(data.pdf, "base64"), contentType: "application/pdf" }],
          });
        } catch (error) {
          throw new QuoteError(`${alsoCustomer ? "ההצעה נשלחה ללקוח. " : ""}השליחה לסוכן נכשלה: ${error instanceof Error ? error.message : "שגיאה לא ידועה"}`);
        }
      };
      // שליחה לסוכן בלבד (בעלים 17.11: "שליחה לסוכן או שליחה ללקוח"), מהחשבון שלו. ההצעה לא מסומנת כנשלחה ללקוח:
      // הסטטוס, הנמענים והמחירון שלה לא משתנים
      if (!data.to.length) {
        const agent = await agentMail();
        await sendToAgent(agent, false);
        // טיוטה שנשלחה לסוכן מסומנת "נשלחה לסוכן"; הצעה שכבר נשלחה ללקוח נשארת "נשלחה"
        await markQuoteSent(sql, member.plantId, quote.id, { toCustomer: false, sentTo: agent.mail, sentBy: signer });
        const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
        await logUserAction(sql, member, "quote.mail", { quoteNo: quote.quote_no, toAgent: true, toCustomer: 0, agentId }, [quote.id]);
        return { sentAt: "", sentTo: agent.mail, sentBy: signer };
      }
      const agentToo = agentId ? await agentMail() : null;
      try {
        await sendPlantMail(member.plantId, {
          to: data.to,
          subject: `הצעת מחיר ${quote.quote_no} · ${quote.customer}`,
          text: [
            contact?.name ? `שלום ${contact.name},` : "שלום,",
            "",
            ...(data.message ? [data.message, ""] : []),
            `מצורפת הצעת מחיר ${quote.quote_no}${what ? ` עבור ${what}` : ""}.`,
            "נשמח לעמוד לרשותכם בכל שאלה.",
            "",
            "בברכה,",
            signer,
            "אות הזהב תעשיית אריזות ודפוס בע״מ",
          ].join("\n"),
          fromName: `${signer} · אות הזהב`,
          attachments: [{ filename: `הצעת מחיר ${quote.quote_no.replace(/\//g, "-")}.pdf`, content: Buffer.from(data.pdf, "base64"), contentType: "application/pdf" }],
        });
      } catch (error) {
        throw new QuoteError(`השליחה נכשלה, ההצעה לא סומנה כנשלחה: ${error instanceof Error ? error.message : "שגיאה לא ידועה"}`);
      }
      const sentTo = [...data.to, ...(agentToo ? [`${agentToo.mail} (סוכן)`] : [])].join(", ");
      const sentAt = await markQuoteSent(sql, member.plantId, quote.id, { toCustomer: true, sentTo, sentBy: signer, contactId: data.contactId });
      if (agentToo) await sendToAgent(agentToo, true);
      // מי קיבל (סוכן / לקוח) — נרשם ביומן הפעולות כמו הוואטסאפ; בלי כתובות, רק כמה ולאיזה סוכן
      const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
      await logUserAction(sql, member, "quote.mail", { quoteNo: quote.quote_no, toAgent: !!agentToo, toCustomer: data.to.length, agentId }, [quote.id]);
      return { sentAt, sentTo, sentBy: signer };
    });
  });

export const convertQuote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    // מזהה בלבד (כמו קודם), או { id, tier } — איזו מדרגת כמות הלקוח הזמין
    if (typeof input === "string") return { quoteId: str(input, 80), tier: 0, item: 0, allowExpired: false };
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    // item — איזה פריט בהצעה (0 = הראשון; הלשונית הפתוחה במסך). allowExpired — אדם אישר במסך הפיכה של הצעה שתוקפה פג
    return {
      quoteId: str(o.id, 80),
      tier: Math.max(0, Math.min(MAX_TIERS - 1, Math.round(num(o.tier)))),
      item: Math.max(0, Math.min(MAX_ITEMS - 1, Math.round(num(o.item)))),
      allowExpired: o.allowExpired === true,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data: { quoteId, tier, item, allowExpired }, context }): Promise<Result<{ orderCode: string; jobNo: string; woId: string }>> => {
    return settle(async () => {
      const member = await quoteMember(context.userId);
      const plantId = member.plantId;
      const sql = await getSql();
      const rows = await sql<{ id: string; quote_no: string; payload: string; order_id: string | null; status: string; sent_at: string | null }>`
        select id, quote_no, payload, order_id, status, sent_at::text as sent_at from quotes
        where id = ${quoteId} and plant_id = ${plantId}
      `;
      const quote = rows[0];
      if (!quote) throw new QuoteError("ההצעה לא נמצאה");
      if (quote.order_id) throw new QuoteError("ההצעה כבר הפכה להזמנה");
      if (quote.status === "cancelled") throw new QuoteError("ההצעה בוטלה. קודם מחזירים אותה");
      if (quote.status === "superseded") throw new QuoteError(SUPERSEDED_MSG);
      const payload = JSON.parse(quote.payload) as unknown;
      // הצעה שתוקפה פג לא הופכת להזמנה בלי אישור במסך (המחיר כבר לא מחייב) — הבדיקה כאן, לא רק במסך
      if (!allowExpired && quoteExpired({ status: quote.status, sentAt: quote.sent_at ?? "", validDays: frozenBook(payload)?.quoteValidDays }, israelYmd())) {
        throw new QuoteError(EXPIRED_MSG);
      }
      const whole = asInput(payload);
      if (item > whole.more.length) throw new QuoteError(`אין פריט ${item + 1} בהצעה`);
      const input = itemAt(whole, item);
      // מהצעה נפתחת טיוטת פקע, וחומר עזר לא נכנס לייצור (בעלים 2.11)
      const auxCard = input.itemCode ? await itemCardFor(sql, plantId, input.itemCode) : null;
      if (auxCard?.aux) throw new QuoteError(`${auxCard.itemCode} הוא חומר עזר: לא נכנס לייצור, מחויב עם האספקה`);
      // מה שלא יעבור לחשבשבת — מתקנים בהצעה, לפני שנפתחת הזמנה: תיאור מעל 100 באותו כלל של פתיחת הזמנה (CTO 25.11, rules/order-hash-checks),
      // ומק״ט ארוך או בתווים שאין בקובץ (CTO 24.11, rules/order-hash). המחיר מחושב בהצעה ולא נבדק (כמו שורה מאוחדת). בלי מק״ט — נפתח לו פריט, למטה
      const noCode = isNoItemCode(input.itemCode);
      const hashProblem =
        blockReasons({ ...orderLineHashChecks({ itemCode: input.itemCode, description: input.description, unitPrice: "" }), noCode: false })[0] ||
        firstHard(lineHashIssues({ itemCode: input.itemCode, description: input.description || input.itemCode, unitPrice: "", qty: 1 }));
      if (hashProblem) throw new QuoteError(`${hashProblem} — מתקנים בהצעה`);
      // הצעה בלי מק״ט: בחשבשבת אין שורה בלי מק״ט (עד 24.11 נפתחה שורת "—"). הפריט של הלקוח באותו תיאור, או פריט חדש GL-… מהתיאור —
      // כמו "עבודה חדשה — מק״ט חדש" בהצעה, בלחיצת ההפיכה עצמה. בלי תיאור: "הצעת מחיר <מספר ההצעה>"
      const itemCode = noCode
        ? await itemForLine(sql, member, { description: input.description.trim() || `הצעת מחיר ${quote.quote_no}`, customer: input.customer, customerCode: input.customerCode, dot: input.dot, origin: "quote" })
        : input.itemCode.trim();
      const book = frozenBook(payload) ?? (await plantRules(plantId));
      const priced = calcQuote(input, book, await dieInStoreOf(plantId, input.dot));
      const chosen = priced.tiers[tier] ?? priced.tiers[0];
      const qty = chosen?.qty ?? input.qty;
      // אותו מיפוי כמו העתקת תהליך מהצעה (rules/quote-job): חומר, גיליון, צבעים, גימורים, הדבקה, אריזה, שלבים חופשיים
      const spec = quoteJobSpec(emptySpec(), input, book, { cardTerms: await cardTerms(plantId, input.customer), unitPrice: chosen && chosen.sale > 0 ? chosen.sale : 0 });
      const traits = quoteJobTraits(input, book);
      const twoSides = sideBActive(input);
      spec.orderSource = "הצעת מחיר";
      spec.sourceRef = quote.quote_no;
      // ברירת המחדל של הלקוח (איסוף עצמי): הזמנה שנפתחת מהצעה נפתחת כאיסוף
      const quoteMethod = inheritDeliveryMethod("", await customerDeliveryDefault(sql, plantId, input.customer));
      spec.deliveryMethod = quoteMethod === "pickup" ? "pickup" : "";
      spec.poRef = quote.quote_no;
      spec.internalNote = `נוצר מהצעת מחיר ${quote.quote_no}${whole.more.length ? ` (פריט ${item + 1})` : ""}${priced.tiers.length > 1 ? ` (כמות ${qty.toLocaleString("he-IL")})` : ""}. ${difficultyNote(input, priced)}`;
      // אותו כלל כמו בקליטת הזמנה: 20 ימי עבודה לפי לוח ישראל, לא 14 ימים קלנדריים
      const dueDate = businessDue();
      spec.openedOn = isoDate(israelToday());
      spec.promisedDate = dueDate;
      const { orderSeq, jobSeq } = await nextOrderBits(plantId);
      const yy = String(new Date().getFullYear() % 100).padStart(2, "0");
      const orderCode = `${yy}/${String(orderSeq).padStart(5, "0")}`;
      const jobNo = String(jobSeq);
      const orderId = crypto.randomUUID();
      const woId = crypto.randomUUID();
      try {
        await sql`
          insert into orders (
            id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details,
            qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type,
            units_per_hour, created_by, spec, station_notes, quote_id, center_traits, delivery_method
          ) values (
            ${orderId}, ${plantId}, ${jobNo}, ${quote.quote_no}, ${orderSeq}, ${orderCode}, ${input.customer},
            ${itemCode}, ${input.description || input.itemCode || "הצעת מחיר"}, ${spec.internalNote},
            ${qty}, ${input.ups}, ${qty}, ${qty}, ${dueDate}, ${twoSides ? "דו צדדי" : "רגיל"},
            ${0}, ${context.userId}, ${JSON.stringify(spec)}, ${"[]"}, ${quote.id}, ${JSON.stringify(traits)}, ${quoteMethod}
          )
        `;
        await sql`
          insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by)
          values (
            ${woId}, ${plantId}, ${jobNo}, ${orderId}, ${qty}, ${qty}, ${twoSides ? "דו צדדי" : "רגיל"}, ${""}, ${"draft"}, ${context.userId}
          )
        `;
        // חיובים מחוץ למחיר היחידה (בעלים 12.11): מבלט בשורה נפרדת ותוספות — שורות חומר עזר באותה הזמנה, בלי פקע,
        // מחויבות עם התעודה הראשונה (rules/aux-item, api/aux-items)
        if (priced.charges.length) {
          const card = await itemCardFor(sql, plantId, QUOTE_CHARGE_ITEM);
          if (!card) {
            await sql`
              insert into items (id, plant_id, item_code, description, origin, aux)
              values (${crypto.randomUUID()}, ${plantId}, ${QUOTE_CHARGE_ITEM}, ${"ORIGINATION cost"}, 'order', true)
              on conflict (plant_id, item_code) do nothing
            `;
          }
          const code = card?.itemCode || QUOTE_CHARGE_ITEM;
          for (const charge of priced.charges) {
            const line = chargeLine(charge, qty);
            const auxSpec = { ...emptySpec(), unitPrice: String(line.unitPrice), orderSource: spec.orderSource, sourceRef: spec.sourceRef, poRef: spec.poRef, paymentTerms: spec.paymentTerms, openedOn: spec.openedOn };
            await sql`
              insert into orders (
                id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details,
                qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes, aux
              ) values (
                ${crypto.randomUUID()}, ${plantId}, ${await nextAuxJobNo(sql, plantId, orderCode)}, ${quote.quote_no}, ${orderSeq}, ${orderCode}, ${input.customer},
                ${code}, ${charge.name}, ${""}, ${line.qty}, ${1}, ${line.qty}, ${line.qty}, ${dueDate}, ${"רגיל"}, ${0}, ${context.userId},
                ${JSON.stringify(auxSpec)}, ${"[]"}, ${true}
              )
            `;
          }
        }
        // רק תחנות שקיימות ופעילות במפעל — לפי הקישור במסך התמחור
        const route = await quoteRoute(sql, plantId, priced.route);
        for (let i = 0; i < route.length; i++) {
          const center = route[i];
          if (!center) continue;
          await sql`
            insert into route_steps (id, work_order_id, seq, center_id, status)
            values (${crypto.randomUUID()}, ${woId}, ${i + 1}, ${center}, ${i === 0 ? "active" : "pending"})
          `;
        }
        // הצמדה דו־צדדית: צד B — פקע עם D (syncSideB), במסלול משלו: הנייר, ההדפסה והגימורים של צד B, עד ההצמדה,
        // ובמפרט שלו הנייר, המשקל, הצבעים והגימורים של צד B (משתמש, 19.10.2026)
        if (twoSides) {
          await syncSideB(sql, plantId, context.userId, woId);
          const sideWo = (await sql<{ id: string; order_id: string }>`
            select id, order_id from work_orders where plant_id = ${plantId} and wo_no = ${`${jobNo}D`} limit 1
          `)[0];
          if (sideWo) {
            const b = sideBInput(input);
            const bPriced = calcQuote(b, book, null);
            const mountStage = stageOf(book, STEPS.find((step) => step.id === "mount")!);
            const bRoute = sideBRoute(await activeRoute(plantId, workRoute([...bPriced.route, mountStage])), await kindResolver(plantId, sql));
            await writeRoute(sql, sideWo.id, bRoute);
            const bPaper = paperName(b.paperId, book);
            const bSpec = {
              ...spec,
              material: bPaper || spec.material,
              gsm: b.gsm ? String(b.gsm) : spec.gsm,
              colorsFace: b.colors ? String(b.colors) : "",
              varnish: b.steps.varnish ? "לכה מים" : "",
              lamination: b.steps.lam ? "כן" : "",
              foil: b.steps.foil ? "כן" : "",
              internalNote: `צד B של ${jobNo} · נוצר מהצעת מחיר ${quote.quote_no}`,
            };
            await sql`update orders set spec = ${JSON.stringify(bSpec)} where id = ${sideWo.order_id}`;
          }
        }
        // תופסים את ההצעה רק אם אף אחד לא הקדים אותנו (שתי לחיצות במקביל)
        const claimed = await sql<{ id: string }>`
          update quotes set order_id = ${orderId}, payload = ${JSON.stringify({ ...(payload && typeof payload === "object" ? payload : {}), book })}
          where id = ${quote.id} and plant_id = ${plantId} and (order_id is null or order_id = '')
          returning id
        `;
        if (!claimed[0]) throw new QuoteError("ההצעה כבר הפכה להזמנה");
      } catch (error) {
        // אין טרנזקציה: מנקים מה שנוצר כדי לא להשאיר פקע יתומה (גם צד B)
        const side = (await sql<{ id: string; order_id: string }>`select id, order_id from work_orders where plant_id = ${plantId} and wo_no = ${`${jobNo}D`}`.catch(() => []))[0];
        if (side) {
          await sql`delete from route_steps where work_order_id = ${side.id}`.catch(() => []);
          await sql`delete from work_orders where id = ${side.id}`.catch(() => []);
          await sql`delete from orders where id = ${side.order_id}`.catch(() => []);
        }
        await sql`delete from route_steps where work_order_id = ${woId}`.catch(() => []);
        await sql`delete from work_orders where id = ${woId}`.catch(() => []);
        await sql`delete from orders where id = ${orderId}`.catch(() => []);
        // שורות החיובים (חומר עזר) של אותה הזמנה
        await sql`delete from orders where plant_id = ${plantId} and order_code = ${orderCode} and aux`.catch(() => []);
        throw error;
      }
      // הצעה בלי מחיר בדרגה שנבחרה: משימה לאדמיניסטרציה להשלים לפני המשלוח (CTO 24.11; order-price-alert.server.ts)
      const { syncPriceTaskSafe } = await import("@/lib/mes/order-price-alert.server");
      await syncPriceTaskSafe(sql, plantId, orderCode);
      // הזמנה שנפתחה מהצעת מחיר: התור נבדק שוב מול ההזמנות הפתוחות (T1)
      const { reconcileAfterSave } = await import("@/lib/mes/mail/reconcile.server");
      await reconcileAfterSave(plantId);
      return { orderCode, jobNo, woId };
    });
  });

export type { StepId };
