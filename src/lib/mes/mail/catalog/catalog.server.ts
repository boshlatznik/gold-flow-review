/**
 * קטלוג הדואר, צד השרת: העובדות שחולצו מהמייל פעם אחת, השמירה (mail_catalog, שורה אחת לכל Message-ID), והמנויים.
 *
 * שלב 1 (18.11.2026) — "צל": הקליטה הקיימת (gmail.server.ts) ממשיכה להחליט ולפתוח הצעות בדיוק כמו קודם, והקטלוג נרשם לצידה.
 * כך אפשר להשוות על הדואר האמיתי מה המנוע אומר מול מה שקרה, לפני שמעבירים אליו את ההחלטות. כשל כאן לא עוצר קליטה של מייל.
 *
 * מנוי (onMail): חלק במערכת נרשם לסוגים שלו (categories.ts CONSUMER_DEF) ומקבל את השורה מהקטלוג עם העובדות — לא את המייל הגולמי.
 * מודול שנמכר בנפרד מקבל רק כשהוא דולק במפעל. תיקון של אדם (correctCatalog) נשמר ליד ההחלטה, והוא שגובר בקריאה.
 */
import { getSql } from "@/lib/db";
import { replyRecipient } from "@/lib/mes/mail/send.server";
import { authoredByUs } from "@/lib/mes/mail/outgoing";
import { isInternal, taxIdsIn } from "@/lib/mes/mail/partners.server";
import type { RouteDecision } from "@/lib/mes/mail/route.server";
import type { PulledOrder } from "@/lib/mes/po-read";
import { CONSUMER_DEF, consumersOf, isMailCategory, type MailCategory, type MailConsumer } from "@/lib/mes/mail/catalog/categories";
import { catalogMail, docNumbers, fileKind, type CatalogFile, type DocNumber } from "@/lib/mes/mail/catalog/engine.server";
import { isRuleCategory, RULE_CATEGORY } from "@/lib/mes/mail/mail-rules";

/** מה שחולץ מהמייל פעם אחת, ונמסר למנויים */
export type MailFacts = {
  /** השולח האמיתי (במייל שהועבר מתיבה שלנו — מכותרות ההעברה) */
  sender: string;
  /** הועבר מתיבה שלנו */
  forwarded: boolean;
  /** מייל יוצא: איש צוות שלנו כתב או ענה (mail/outgoing.ts). חסר בשורות ישנות = נכנס */
  outgoing?: boolean;
  /** ח.פ. שמופיעים במסמכים (לא שלנו) */
  taxIds: string[];
  docNumbers: DocNumber[];
  files: { name: string; size: number; kind: ReturnType<typeof fileKind> }[];
  /** מה שנקרא מקובצי ההזמנה (אחרי הקריאה), שורה לכל קובץ */
  orders?: OrderFacts[];
};

export type OrderFacts = { file: string; customer: string; taxId: string; orderNo: string; customerPo: string; lines: number; due: string; currency: string; error: string };

export type CatalogEntry = {
  plantId: string;
  messageKey: string;
  from: string;
  subject: string;
  receivedAt: string;
  category: MailCategory;
  /** הקטגוריה שתיקן אדם, אם תיקן */
  corrected: MailCategory | "";
  rule: string;
  by: "rule" | "ai" | "human";
  reason: string;
  partner: { id: string; name: string } | null;
  facts: MailFacts;
};

export type CatalogMail = { from: string; subject: string; body: string; receivedAt?: Date | null; files: CatalogFile[]; texts: string[] };

/* ───────────── מנויים ───────────── */

type Handler = (entry: CatalogEntry) => Promise<void> | void;
const handlers = new Map<MailConsumer, Handler[]>();

/** רישום של חלק במערכת לסוגי המיילים שלו. מחזיר ביטול (לבדיקות) */
export function onMail(consumer: MailConsumer, handler: Handler): () => void {
  handlers.set(consumer, [...(handlers.get(consumer) ?? []), handler]);
  return () => handlers.set(consumer, (handlers.get(consumer) ?? []).filter((h) => h !== handler));
}

/** מסירה למנויים של הקטגוריה. מודול כבוי במפעל לא מקבל. מנוי שנכשל לא עוצר את האחרים ולא את הקליטה */
export async function publish(entry: CatalogEntry): Promise<MailConsumer[]> {
  const delivered: MailConsumer[] = [];
  const category = entry.corrected || entry.category;
  for (const consumer of consumersOf(category)) {
    const list = handlers.get(consumer) ?? [];
    if (!list.length) continue;
    const moduleId = CONSUMER_DEF[consumer].module;
    if (moduleId) {
      const sql = await getSql();
      const on = await sql<{ on: boolean }>`select exists (select 1 from plant_modules where plant_id = ${entry.plantId} and module_id = ${moduleId} and enabled) as on`;
      if (!on[0]?.on) continue;
    }
    for (const handler of list) {
      try {
        await handler(entry);
      } catch (error) {
        console.error(`mail catalog: ${consumer} failed on ${category}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    delivered.push(consumer);
  }
  return delivered;
}

/**
 * המנוי הראשון (18.11.2026): אישור גרפיקה מלקוח מגיע לקדם דפוס כמשימה (mail/catalog/prepress-tasks.server.ts).
 * נרשם כאן, בטעינת הקטלוג, כדי שכל מי שמקטלג מייל ימסור אותו גם בלי להכיר את המנויים.
 */
onMail("prepress", async (entry) => {
  const { graphicsApprovalTask } = await import("@/lib/mes/mail/catalog/prepress-tasks.server");
  await graphicsApprovalTask(entry);
});

/** בקשה של לקוח להצעת מחיר מגיעה למכירות כמשימה (mail/catalog/quote-tasks.server.ts). הצעה שיצאה מאיתנו רק נרשמת */
onMail("quotes", async (entry) => {
  const { quoteRequestTask } = await import("@/lib/mes/mail/catalog/quote-tasks.server");
  await quoteRequestTask(entry);
});

/* ───────────── עובדות ושמירה ───────────── */

export function factsOf(mail: CatalogMail): MailFacts {
  const sender = replyRecipient(mail.from, mail.body);
  return {
    sender,
    forwarded: isInternal(mail.from) && sender !== mail.from,
    outgoing: authoredByUs({ from: mail.from, subject: mail.subject, body: mail.body }),
    taxIds: [...new Set(mail.texts.flatMap(taxIdsIn))].slice(0, 8),
    docNumbers: docNumbers(mail.subject, mail.body),
    files: mail.files.slice(0, 30).map((f) => ({ name: f.name, size: f.size, kind: fileKind(f) })),
  };
}

type Row = {
  message_key: string;
  from_address: string;
  subject: string;
  received_at: string | null;
  category: string;
  corrected: string;
  rule: string;
  decided_by: string;
  reason: string;
  partner_id: string;
  partner_name: string;
  facts: MailFacts | string | null;
};

function entryOf(plantId: string, r: Row): CatalogEntry {
  const facts = (typeof r.facts === "string" ? (JSON.parse(r.facts) as MailFacts) : r.facts) ?? { sender: "", forwarded: false, taxIds: [], docNumbers: [], files: [] };
  return {
    plantId,
    messageKey: r.message_key,
    from: r.from_address,
    subject: r.subject,
    receivedAt: r.received_at ?? "",
    category: isMailCategory(r.category) ? r.category : "other",
    corrected: isMailCategory(r.corrected) ? r.corrected : "",
    rule: r.rule,
    by: r.decided_by === "ai" || r.decided_by === "human" ? r.decided_by : "rule",
    reason: r.reason,
    partner: r.partner_id ? { id: r.partner_id, name: r.partner_name } : null,
    facts,
  };
}

/**
 * מייל אחד לקטלוג: המנוע מחליט, העובדות נשמרות, והמנויים מקבלים. אותו Message-ID שוב — אותה שורה מתעדכנת (פעם אחת בלבד),
 * ותיקון של אדם נשאר. מחזיר את השורה.
 */
export async function catalogIncoming(
  plantId: string,
  messageKey: string,
  mail: CatalogMail,
  route: RouteDecision | null,
  opts: { dieThread?: boolean; orderUpdate?: boolean } = {},
): Promise<CatalogEntry> {
  const decision = catalogMail({
    from: mail.from,
    subject: mail.subject,
    body: mail.body,
    files: mail.files,
    texts: mail.texts,
    route: route
      ? { decision: route.decision, reason: route.reason, role: route.role, verdict: route.verdict, dataCategory: isRuleCategory(route.dataRule?.category) ? RULE_CATEGORY[route.dataRule.category].catalog : undefined }
      : null,
    dieThread: opts.dieThread,
    orderUpdate: opts.orderUpdate,
  });
  const facts = factsOf(mail);
  const sql = await getSql();
  const rows = await sql<Row>`
    insert into mail_catalog (id, plant_id, message_key, from_address, subject, received_at, category, rule, decided_by, reason, partner_id, partner_name, facts)
    values (${crypto.randomUUID()}, ${plantId}, ${messageKey.slice(0, 300)}, ${mail.from}, ${mail.subject.slice(0, 300)}, ${mail.receivedAt ? mail.receivedAt.toISOString() : null},
            ${decision.category}, ${decision.rule}, ${decision.by}, ${decision.reason.slice(0, 400)}, ${route?.partner?.id ?? ""}, ${route?.partner?.name ?? ""}, ${JSON.stringify(facts)}::jsonb)
    on conflict (plant_id, message_key) do update set category = excluded.category, rule = excluded.rule, decided_by = excluded.decided_by, reason = excluded.reason,
      partner_id = excluded.partner_id, partner_name = excluded.partner_name,
      facts = case when jsonb_exists(mail_catalog.facts, 'orders') then excluded.facts || jsonb_build_object('orders', mail_catalog.facts -> 'orders') else excluded.facts end,
      updated_at = now()
    returning message_key, from_address, subject, received_at::text as received_at, category, corrected, rule, decided_by, reason, partner_id, partner_name, facts
  `;
  const entry = entryOf(plantId, rows[0]!);
  await publish(entry);
  return entry;
}

/**
 * הקריאה מתוך הקליטה (שלב הצל): הקטלוג נרשם לצד מה שהקליטה החליטה. כשל כאן נרשם ביומן ולא עוצר קליטה של מייל.
 */
export async function catalogShadow(...args: Parameters<typeof catalogIncoming>): Promise<void> {
  try {
    await catalogIncoming(...args);
  } catch (error) {
    console.error(`mail catalog failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** אחרי קריאת קובצי ההזמנה: מה שנקרא מכל קובץ נכנס לעובדות, כדי שאף חלק לא יקרא את הקובץ שוב */
export async function catalogOrders(plantId: string, messageKey: string, drafts: { order: PulledOrder | null; file: string; error: string }[]): Promise<void> {
  const orders: OrderFacts[] = drafts.map((d) => ({
    file: d.file,
    customer: d.order?.customer ?? "",
    taxId: d.order?.taxId ?? "",
    orderNo: d.order?.orderNo ?? "",
    customerPo: d.order?.customerPo ?? "",
    lines: d.order?.lines.length ?? 0,
    due: d.order?.dueDate ?? "",
    currency: d.order?.currency ?? "",
    error: d.error,
  }));
  const sql = await getSql();
  await sql`
    update mail_catalog set facts = facts || ${JSON.stringify({ orders })}::jsonb, updated_at = now()
    where plant_id = ${plantId} and message_key = ${messageKey.slice(0, 300)}
  `;
}

/** תיקון של אדם: הקטגוריה שהוא קבע נשמרת ליד ההחלטה של המנוע, והיא שנמסרת מעכשיו */
export async function correctCatalog(plantId: string, messageKey: string, category: MailCategory, byName: string): Promise<CatalogEntry | null> {
  const sql = await getSql();
  const rows = await sql<Row>`
    update mail_catalog set corrected = ${category}, corrected_by = ${byName.slice(0, 120)}, corrected_at = now(), updated_at = now()
    where plant_id = ${plantId} and message_key = ${messageKey}
    returning message_key, from_address, subject, received_at::text as received_at, category, corrected, rule, decided_by, reason, partner_id, partner_name, facts
  `;
  return rows[0] ? entryOf(plantId, rows[0]) : null;
}

/** הקטלוג של המפעל, מהחדש לישן. category — רק הסוג הזה (אחרי תיקון של אדם) */
export async function listCatalog(plantId: string, opts: { category?: MailCategory; days?: number; limit?: number } = {}): Promise<{ items: CatalogEntry[]; counts: Record<string, number> }> {
  const sql = await getSql();
  const days = Math.min(Math.max(opts.days ?? 30, 1), 365);
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 300);
  const category = opts.category ?? "";
  const rows = await sql<Row>`
    select message_key, from_address, subject, received_at::text as received_at, category, corrected, rule, decided_by, reason, partner_id, partner_name, facts
    from mail_catalog
    where plant_id = ${plantId} and created_at > now() - make_interval(days => ${days})
      and (${category} = '' or coalesce(nullif(corrected, ''), category) = ${category})
    order by coalesce(received_at, created_at) desc limit ${limit}
  `;
  const counted = await sql<{ category: string; n: number }>`
    select coalesce(nullif(corrected, ''), category) as category, count(*)::int as n from mail_catalog
    where plant_id = ${plantId} and created_at > now() - make_interval(days => ${days})
    group by 1
  `;
  return { items: rows.map((r) => entryOf(plantId, r)), counts: Object.fromEntries(counted.map((c) => [c.category, Number(c.n)])) };
}
