/**
 * העבודה שכבר קיימת למייל שאין בו מספר הזמנה שלנו (18.11.2026, פריט 3c6a8295): לפני "הזמנה חדשה" בודקים גם —
 * • השרשור: מייל קודם באותו שרשור (References / אותו נושא) שכבר אושר כהזמנה, ויש לה פקע.
 * • המבלט: מספר מבלט (DOT / Dot / MY / DGLW…) שבמייל, בשרשור המצוטט או במייל קודם של השרשור — מול הפקעות שהמבלט רשום בהן.
 * • שם המוצר: נושא השרשור מול התיאור של הפקעות הפתוחות של אותו לקוח (שתי מילים משותפות ומעלה). שם דומה לבדו הוא רמז, לא הכרעה.
 *
 * • קובץ הגרפיקה (18.11, פריט b2a3a2fa, לקוח ב): מספר המבלט כתוב בקובץ ולא במייל — בשכבת הטקסט של ה־PDF, גם בלי קידומת ("162331"
 *   מול "MY162331" בפקע), ואם הוא מצויר ולא טקסט — מהחותמת שבתמונה (artwork-stamp.server.ts). מספר בלי קידומת נחשב רק מול מבלט
 *   של פקע של אותו לקוח: לבדו הוא סתם מספר.
 *
 * dieKnown — למייל שנכנס כהזמנה בלי מספר הזמנת לקוח: מבלט של פקע פתוחה של אותו לקוח = "כבר נפתחה" (גם כשהכמות במייל אחרת).
 *   מבלט שכל הפקעות שלו הסתיימו אינו "כבר נפתחה": מבלט חוזר בהזמנות חוזרות (לקוח ב: 162331 בהזמנות 5351, 5315, 5267) — הערה בלבד.
 * threadJob — לתגובה בשרשור בלי קובץ הזמנה: מה שנמצא סוגר אותה כ"לא הזמנה חדשה" (pre-rules.server.ts hardRule).
 * similarJobs — למייל שנכנס לתור כהזמנה בלי קובץ הזמנה: הערה למנהל על עבודה שנראית אותה עבודה. לא חוסם ולא סוגר.
 *
 * מספר הזמנת לקוח שלא נמצא ב־GOLD FLOW אינו אומר שההזמנה חדשה: גם הבדיקה בחשבשבת נדרשת (hash-check, מסך האישורים).
 * לא עושה: לא מחליט על המייל ולא כותב כלום.
 */
import { getSql } from "@/lib/db";
import { diesInMail, dotKey, sameDie } from "@/lib/mes/rules/dies";
import type { KnownJob, OrderUpdate } from "@/lib/mes/mail/order-update";
import { sharedWords } from "@/lib/mes/mail/approval-reply";
import { threadTopic } from "@/lib/mes/mail/same-mail";

export type ThreadMail = {
  subject: string;
  body: string;
  fileNames: string[];
  refs?: string[];
  /** שכבת הטקסט של הקבצים המצורפים (PDF) */
  texts?: string[];
  /** מספרים שנקראו מחותמת הגרפיקה בתמונה (artwork-stamp.server.ts) */
  stamp?: string[];
};
export type FoundJob = { jobNo: string; orderNo: string; customer: string; description: string; by: "thread" | "die" | "name"; why: string };

const key = (v: string) => String(v ?? "").toLowerCase().replace(/["״'׳.,\s/-]+/g, " ").trim();
const sameName = (a: string, b: string) => {
  const x = key(a);
  const y = key(b);
  return Boolean(x) && Boolean(y) && (x === y || x.includes(y) || y.includes(x));
};
const cleanRefs = (refs: string[] | undefined) => [...new Set((refs ?? []).map((r) => String(r ?? "").trim()).filter((r) => r.length > 3))].slice(0, 30);

type Earlier = { id: string; internet_message_id: string; subject: string; excerpt: string; skip_reason: string; attachments: string };

/** המיילים הקודמים של השרשור שנקלטו אצלנו: לפי References, או אותו נושא (בלי RE / FW) בחצי השנה האחרונה */
async function earlierInThread(plantId: string, mail: ThreadMail): Promise<Earlier[]> {
  const refs = cleanRefs(mail.refs);
  const topic = threadTopic(mail.subject);
  if (!refs.length && topic.length < 6) return [];
  const sql = await getSql();
  const rows = await sql<Earlier>`
    select id, internet_message_id, subject, excerpt, skip_reason, attachments from mail_messages
    where plant_id = ${plantId} and created_at > now() - interval '180 days'
      and (internet_message_id in (select jsonb_array_elements_text(${JSON.stringify(refs)}::jsonb))
           or (${topic.length >= 6} and subject ilike ${`%${topic.slice(0, 120).replace(/[%_\\]/g, "\\$&")}%`}))
    order by created_at desc limit 40
  `;
  // "ilike" תופס גם נושא שרק מכיל את הנושא הזה: נשאר רק מייל מה־References, או נושא זהה
  return rows.filter((r) => refs.includes(r.internet_message_id) || (topic.length >= 6 && threadTopic(r.subject) === topic));
}

export type JobRow = { job_no: string; order_no: string; customer: string; description: string; details: string | null; center_traits: string | null; item_code?: string | null; qty_ordered?: number; opened_on?: string; floor?: number; draft?: number; any_wo?: number };

export function dieOf(row: JobRow): string[] {
  let dot = "";
  try {
    dot = String((JSON.parse(row.center_traits || "{}") as { die?: { dot?: string } }).die?.dot ?? "");
  } catch {
    dot = "";
  }
  // גם מהתיאור, מהפרטים ומהמק״ט: "סירות - MY162331", "Dot156043"
  return [...new Set([dotKey(dot), ...diesInMail(`${row.description}\n${row.details ?? ""}\n${row.item_code ?? ""}`, false).map(dotKey)].filter(Boolean))];
}

/** הפקעות שהמבלט רשום בהן (במאפייני השטאנץ, או בתיאור / בפרטים). הזמנה שבוטלה וחומר עזר — לא */
async function jobsOfDie(plantId: string, die: string): Promise<JobRow[]> {
  const k = dotKey(die);
  const digits = (k.match(/\d+/g) ?? []).sort((a, b) => b.length - a.length)[0] ?? "";
  if (digits.length < 4) return [];
  const sql = await getSql();
  const like = `%${digits}%`;
  const rows = await sql<JobRow>`
    select o.job_no, o.order_no, o.customer, o.description, coalesce(nullif(o.lot, ''), o.details) as details, o.center_traits
    from orders o
    where o.plant_id = ${plantId} and o.cancelled_at is null and not o.aux
      and (o.center_traits ilike ${like} or o.description ilike ${like} or o.details ilike ${like} or o.lot ilike ${like})
    order by o.created_at desc limit 80
  `;
  // אותו מבלט בכל כתיב: 162331 = MY162331 = Dot162331 = DOT162331 (rules/dies sameDie)
  return rows.filter((r) => dieOf(r).some((d) => sameDie(d, k)));
}

/** מספרים של 5–6 ספרות שעומדים לבדם בטקסט של קובץ גרפיקה (לא מידה "143.0", לא ברקוד, לא תאריך): מועמדים למספר מבלט */
export function attachmentNumbers(texts: string[]): string[] {
  const out = new Set<string>();
  for (const text of texts) {
    for (const m of String(text ?? "").matchAll(/(?<![\d.,/:-])(\d{5,6})(?![\d.,/:-]|\s*(?:מ"מ|מ״מ|mm|cm|ס"מ|ס״מ|gr|גרם))/g)) out.add(m[1]!);
    if (out.size >= 12) break;
  }
  return [...out].slice(0, 12);
}

/** כל ההזמנות של הלקוח (עם מצב הפקעות), להשוואה מול מספר בלי קידומת */
export async function customerJobs(plantId: string, names: string[]): Promise<JobRow[]> {
  if (!names.length) return [];
  const sql = await getSql();
  const rows = await sql<JobRow>`
    select o.job_no, o.order_no, o.customer, o.description, coalesce(nullif(o.lot, ''), o.details) as details, o.center_traits, o.item_code, o.qty_ordered,
           (o.created_at at time zone 'Asia/Jerusalem')::date::text as opened_on,
           (select count(*) from work_orders w where w.order_id = o.id and w.status in ('released', 'held'))::int as floor,
           (select count(*) from work_orders w where w.order_id = o.id and w.status = 'draft')::int as draft,
           (select count(*) from work_orders w where w.order_id = o.id and w.status <> 'cancelled')::int as any_wo
    from orders o
    where o.plant_id = ${plantId} and o.cancelled_at is null and not o.aux and o.created_at > now() - interval '3 years'
    order by o.created_at desc limit 4000
  `;
  return rows.filter((r) => names.some((n) => sameName(r.customer, n)));
}

export const screenOf = (r: JobRow): KnownJob["screen"] => (Number(r.floor) ? "floor" : Number(r.draft) ? "release" : Number(r.any_wo) === 0 ? "open" : "done");

/**
 * מייל בלי מספר הזמנת לקוח שנכנס כהזמנה: העבודה כבר קיימת לפי המבלט — במייל, בשרשור, בשכבת הטקסט של קובץ הגרפיקה או בחותמת שבתמונה.
 * known — "כבר נפתחה" (פקע פתוחה של הלקוח עם המבלט; הכמות במייל לא משנה). note — המבלט מוכר רק מפקעות שהסתיימו: הערה למנהל.
 * הלקוח חייב להיות ידוע: מספר בלי קידומת, ומבלט של לקוח אחר, לא קובעים כלום.
 */
export async function dieKnown(plantId: string, mail: ThreadMail, customer: string | string[]): Promise<{ known: OrderUpdate | null; note: string }> {
  const none = { known: null, note: "" };
  const names = (Array.isArray(customer) ? customer : [customer]).filter((n) => key(n).length >= 2);
  if (!names.length) return none;
  const earlier = await earlierInThread(plantId, mail);
  const explicit = [...diesOf(mail, earlier), ...diesInMail((mail.texts ?? []).join("\n"), false)];
  const loose = [...attachmentNumbers(mail.texts ?? []), ...(mail.stamp ?? [])];
  const wanted = [...new Set([...explicit, ...loose].map(dotKey).filter((k) => /\d{5,}/.test(k)))];
  if (!wanted.length) return none;
  const hits = (await customerJobs(plantId, names))
    .map((r) => ({ row: r, die: wanted.find((w) => dieOf(r).some((d) => sameDie(d, w))) ?? "" }))
    .filter((h) => h.die);
  if (!hits.length) return none;
  const die = hits[0]!.die;
  const same = hits.filter((h) => sameDie(h.die, die)).map((h) => h.row);
  const where = (mail.stamp ?? []).some((n) => sameDie(dotKey(n), die)) && !explicit.some((d) => sameDie(dotKey(d), die)) && !attachmentNumbers(mail.texts ?? []).some((n) => sameDie(dotKey(n), die))
    ? "מהחותמת שבקובץ הגרפיקה"
    : (mail.texts ?? []).some((t) => t.includes((die.match(/\d{5,}/) ?? [""])[0]!))
      ? "מתוך קובץ הגרפיקה"
      : "מהמייל";
  const open = same.filter((r) => screenOf(r) !== "done");
  if (!open.length) {
    const done = [...new Set(same.map((r) => r.job_no))].sort().slice(0, 6);
    return { known: null, note: `אותו מבלט (${die}, ${where}) כמו פקע ${done.join(", ")} שכבר הסתיימה — אולי הזמנה חוזרת: לבדוק, גם בחשבשבת` };
  }
  // הפקע הפתוחה קודם; הפקעות האחרות של אותה הזמנה אחריה
  const orderNo = open[0]!.order_no;
  const jobs: KnownJob[] = same
    .filter((r) => r.order_no === orderNo)
    .sort((a, b) => Number(screenOf(a) === "done") - Number(screenOf(b) === "done") || a.job_no.localeCompare(b.job_no))
    .slice(0, 12)
    .map((r) => ({ jobNo: r.job_no, screen: screenOf(r), itemCode: r.item_code ?? "", qty: Number(r.qty_ordered ?? 0) }));
  const others = [...new Set(same.filter((r) => r.order_no !== orderNo).map((r) => r.job_no))].sort().slice(0, 6);
  const nos = jobs.map((j) => j.jobNo).join(", ");
  const text = `מבלט ${die} ${where}${others.length ? ` · אותו מבלט גם ב${others.length === 1 ? "פקע" : "פקעות"} ${others.join(", ")}` : ""} · הכמות שבמייל לא הושוותה`;
  return {
    known: {
      kind: "already_open",
      orderNo,
      customer: open[0]!.customer,
      state: "open",
      jobs,
      diffs: [],
      markers: [],
      basis: "die",
      summary: `כבר נפתחה: ${jobs.length === 1 ? "פקע" : "פקעות"} ${nos} (מבלט ${die} ${where})${orderNo ? ` · הזמנת לקוח ${orderNo}` : ""} · ${open[0]!.customer}`.slice(0, 600),
      text: text.slice(0, 900),
    },
    note: "",
  };
}

/**
 * רק של הלקוח כשהוא ידוע (כמה שמות אפשריים: הלקוח שנקרא מהמייל, והלקוח של השולח); בלי לקוח ידוע — רק כשכל מה שנמצא שייך
 * ללקוח אחד (מספר של לקוח אחר לא סוגר מייל).
 */
function ofCustomer<T extends { customer: string }>(rows: T[], customer: string | string[]): T[] {
  const names = (Array.isArray(customer) ? customer : [customer]).filter((n) => key(n).length >= 2);
  if (names.length) return rows.filter((r) => names.some((n) => sameName(r.customer, n)));
  return new Set(rows.map((r) => key(r.customer))).size === 1 ? rows : [];
}

/** מספרי המבלט שבמייל ובמיילים הקודמים של השרשור */
function diesOf(mail: ThreadMail, earlier: Earlier[]): string[] {
  const names = (raw: string) => {
    try {
      return (JSON.parse(raw || "[]") as { name?: string }[]).map((f) => f.name ?? "").join("\n");
    } catch {
      return "";
    }
  };
  const text = [mail.subject, mail.body, mail.fileNames.join("\n"), ...(mail.texts ?? []), ...earlier.flatMap((e) => [e.subject, e.excerpt, e.skip_reason, names(e.attachments)])].join("\n");
  return diesInMail(text, false).slice(0, 4);
}

/** הזמנה שכבר נפתחה מאותו שרשור: הצעה מאושרת של מייל קודם, שיש להזמנה שלה פקע */
async function orderOfThread(plantId: string, earlier: Earlier[], customer: string | string[]): Promise<FoundJob[]> {
  if (!earlier.length) return [];
  const sql = await getSql();
  const approved = await sql<{ payload: string }>`
    select p.payload from mail_proposals p
    where p.plant_id = ${plantId} and p.status = 'approved' and p.kind in ('new_order', 'update', 'already_open')
      and p.message_id in (select jsonb_array_elements_text(${JSON.stringify(earlier.map((e) => e.id))}::jsonb))
    limit 20
  `;
  const numbers = new Set<string>();
  for (const a of approved) {
    try {
      const no = String((JSON.parse(a.payload || "{}") as { order?: { orderNo?: string } }).order?.orderNo ?? "").trim();
      if (no.length >= 3) numbers.add(no);
    } catch {
      // הצעה בלי הזמנה קריאה
    }
  }
  if (!numbers.size) return [];
  const rows = await sql<JobRow>`
    select o.job_no, o.order_no, o.customer, o.description, o.details, o.center_traits from orders o
    where o.plant_id = ${plantId} and o.cancelled_at is null and not o.aux
      and o.order_no in (select jsonb_array_elements_text(${JSON.stringify([...numbers])}::jsonb))
    order by o.job_no limit 30
  `;
  return ofCustomer(rows, customer).map((r) => ({ jobNo: r.job_no, orderNo: r.order_no, customer: r.customer, description: r.description, by: "thread" as const, why: `הזמנה ${r.order_no} נפתחה מאותו שרשור` }));
}

async function byDie(plantId: string, dies: string[], customer: string | string[]): Promise<FoundJob[]> {
  const out: FoundJob[] = [];
  for (const die of dies) {
    const rows = ofCustomer(await jobsOfDie(plantId, die), customer);
    for (const r of rows.slice(0, 6)) out.push({ jobNo: r.job_no, orderNo: r.order_no, customer: r.customer, description: r.description, by: "die", why: `מבלט ${die}` });
  }
  return out;
}

/** העבודה הקיימת של תגובה בשרשור: קודם הזמנה שנפתחה מהשרשור, אחר כך המבלט. null — לא נמצאה */
export async function threadJob(plantId: string, mail: ThreadMail, customer: string): Promise<{ jobs: FoundJob[]; text: string } | null> {
  const earlier = await earlierInThread(plantId, mail);
  const fromThread = await orderOfThread(plantId, earlier, customer);
  const jobs = fromThread.length ? fromThread : await byDie(plantId, diesOf(mail, earlier), customer);
  if (!jobs.length) return null;
  return { jobs, text: foundText(jobs) };
}

/** "פקע 192494, 192493 (מבלט DOT156043)" */
export function foundText(jobs: FoundJob[]): string {
  const groups = new Map<string, string[]>();
  for (const j of jobs) groups.set(j.why, [...(groups.get(j.why) ?? []), j.jobNo]);
  return [...groups].map(([why, nos]) => `פקע ${[...new Set(nos)].sort().slice(0, 6).join(", ")} (${why})`).join("; ");
}

/**
 * עבודות קיימות שנראות אותה עבודה, למייל שנכנס לתור בלי קובץ הזמנה: לפי מבלט, ולפי שם המוצר (נושא המייל מול התיאור של
 * הפקעות הפתוחות של הלקוח). ההערה למנהל, או "".
 */
export async function similarJobs(plantId: string, mail: ThreadMail, customer: string | string[]): Promise<string> {
  const names = (Array.isArray(customer) ? customer : [customer]).filter((n) => key(n).length >= 2);
  const earlier = await earlierInThread(plantId, mail);
  const found: FoundJob[] = [...(await orderOfThread(plantId, earlier, customer)), ...(await byDie(plantId, diesOf(mail, earlier), customer))];
  if (names.length) {
    const sql = await getSql();
    const open = await sql<JobRow>`
      select o.job_no, o.order_no, o.customer, o.description, o.details, o.center_traits from orders o
      where o.plant_id = ${plantId} and o.cancelled_at is null and not o.aux and o.created_at > now() - interval '180 days'
        and exists (select 1 from work_orders w where w.order_id = o.id and w.status in ('draft', 'released', 'held'))
      order by o.created_at desc limit 400
    `;
    for (const r of open) {
      if (!names.some((n) => sameName(r.customer, n)) || found.some((f) => f.jobNo === r.job_no)) continue;
      const shared = sharedWords(mail.subject, r.description);
      if (shared.length >= 2) found.push({ jobNo: r.job_no, orderNo: r.order_no, customer: r.customer, description: r.description, by: "name", why: `שם דומה: ${shared.slice(0, 4).join(", ")}` });
      if (found.length >= 6) break;
    }
  }
  if (!found.length) return "";
  return `אולי כבר נפתחה: ${foundText(found.slice(0, 6))} — לבדוק לפני פתיחה (גם בחשבשבת)`;
}
