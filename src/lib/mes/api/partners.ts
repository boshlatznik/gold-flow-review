/**
 * ספקים ולקוחות (מנהל): הרשימה לקליטת מיילים — לקוח בלבד / ספק בלבד / לקוח וגם ספק, ח.פ., דומיינים, ואנשי הקשר
 * שמתכתבים איתנו. ובדיקת הקליטה: כל מייל מה־Gmail (פעם אחת, גם כשהגיע מכמה תיבות) עובר את הניתוב החדש,
 * הזמנה — גם נקראת, והמנהל מאשר או מתקן; התיקון מלמד (תפקיד השולח, דוגמה לשער).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";

export type PartnerRow = {
  id: string;
  name: string;
  role: "customer" | "supplier" | "both";
  taxId: string;
  domains: string;
  customerName: string;
  decidedBy: string;
  /** מושבת: לא נספר כספק או לקוח במיון המיילים ולא מוצע ב־COC. ההיסטוריה נשארת */
  active: boolean;
  contacts: { email: string; name: string; mails: number; lastSeen: string }[];
};

export type RouteCopy = { messageId: string; from: string; received: string };
export type RouteMail = {
  key: string;
  subject: string;
  received: string;
  copies: RouteCopy[];
  files: string[];
  /** הקבצים לא נשמרו (המייל סומן "לא הזמנה" בקליטה) — הניתוב רק לפי השולח, הנושא והגוף */
  filesMissing: boolean;
  route: RouteResult | null;
};
export type RouteOrder = { file: string; customer: string; taxId: string; orderNo: string; lines: number; first: string; due: string; error: string };
export type RouteResult = {
  decision: string;
  reason: string;
  sender: string;
  partner: string;
  role: string;
  question: string;
  learned: string[];
  orders: RouteOrder[];
  review: string;
  reviewNote: string;
  reviewedBy: string;
};

const ROLES = ["customer", "supplier", "both"] as const;

export const listPartners = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PartnerRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const { loadPartners } = await import("@/lib/mes/mail/partners.server");
      const book = await loadPartners(member.plantId, { all: true });
      return book.partners.map((p) => ({
        id: p.id,
        name: p.name,
        role: p.role,
        taxId: p.taxId,
        domains: p.domains.join(", "),
        customerName: p.customerName,
        decidedBy: p.decidedBy,
        active: p.active,
        contacts: book.contacts.filter((c) => c.partnerId === p.id).map((c) => ({ email: c.email, name: c.name, mails: c.mails, lastSeen: c.lastSeen })),
      }));
    });
  });

/** שמירה של שותף (חדש או קיים): שם, תפקיד, ח.פ., דומיינים. מה שהמנהל קבע לא משתנה אוטומטית */
export const savePartner = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const role = str(o.role, 20) as PartnerRow["role"];
    return { id: str(o.id, 80), name: str(o.name, 120).trim(), role: ROLES.includes(role) ? role : "customer", taxId: str(o.taxId, 20).replace(/\D/g, ""), domains: str(o.domains, 400) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PartnerRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.name) throw new MesError("צריך שם");
      // דומיין — מזהה את כל החברה. כתובת מלאה (user20@example.com) — איש קשר קבוע; דומיין ציבורי (gmail…) לא נשמר כדומיין
      const { domainOf } = await import("@/lib/mes/mail/partners.server");
      const entries = data.domains.split(/[\s,;]+/).map((d) => d.trim().toLowerCase()).filter(Boolean);
      const emails = entries.filter((d) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d));
      const domains = [...new Set(entries.map((d) => (d.includes("@") ? domainOf(d) : d)).filter(Boolean))].join(",");
      const sql = await getSql();
      const id = data.id || crypto.randomUUID();
      if (data.id) {
        const done = await sql`update partners set name = ${data.name}, role = ${data.role}, tax_id = ${data.taxId}, domains = ${domains}, decided_by = 'manager', updated_at = now() where id = ${data.id} and plant_id = ${member.plantId} returning id`;
        if (!done.length) throw new MesError("לא נמצא ברשימה");
        // אנשי קשר מהדומיינים של החברה — עוברים אליה (גם כאלה שנקשרו קודם לחברה אחרת)
        if (domains) await sql`update partner_contacts set partner_id = ${data.id} where plant_id = ${member.plantId} and lower(split_part(email, '@', 2)) = any(${domains.split(",")})`;
      } else {
        await sql`insert into partners (id, plant_id, name, role, tax_id, domains, decided_by) values (${id}, ${member.plantId}, ${data.name}, ${data.role}, ${data.taxId}, ${domains}, 'manager')`;
      }
      for (const email of emails) {
        await sql`
          insert into partner_contacts (id, plant_id, partner_id, email, name, mails, last_seen)
          values (${crypto.randomUUID()}, ${member.plantId}, ${id}, ${email}, '', 0, null)
          on conflict (plant_id, email) do update set partner_id = excluded.partner_id
        `;
      }
      const res = await listPartners();
      if (!res.ok) throw new MesError(res.error);
      return res.data;
    });
  });

/** השבתה והפעלה מחדש (בעלים, 1.11.2026). לא מוחקים: מיילים ותעודות כבר מצביעים עליו */
export const setPartnerActive = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), active: o.active === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PartnerRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const done = await sql`update partners set active = ${data.active}, updated_at = now() where id = ${data.id} and plant_id = ${member.plantId} returning id`;
      if (!done.length) throw new MesError("לא נמצא ברשימה");
      const res = await listPartners();
      if (!res.ok) throw new MesError(res.error);
      return res.data;
    });
  });

/** המיילים לבדיקה: 14 יום אחורה, כל מייל פעם אחת (אותו תוכן מכמה תיבות — עותקים), ומה הניתוב החליט עליו */
export const listRouteMails = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<RouteMail[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return routeMails(member.plantId);
    });
  });

async function routeMails(plantId: string): Promise<RouteMail[]> {
  const sql = await getSql();
  const { contentKey } = await import("@/lib/mes/mail/same-mail");
  const rows = await sql<{ id: string; internet_message_id: string; from_address: string; subject: string; excerpt: string; attachments: string; received: string; state: string }>`
    select m.id, m.internet_message_id, m.from_address, m.subject, m.excerpt, m.attachments, coalesce(m.received_at, m.created_at)::text as received, m.state
    from mail_messages m join mailboxes b on b.id = m.mailbox_id
    where m.plant_id = ${plantId} and b.source = 'gmail' and m.created_at > now() - interval '14 days'
    order by coalesce(m.received_at, m.created_at)
  `;
  const stored = await sql<{ message_id: string; name: string }>`
    select f.message_id, f.name from mail_files f where f.plant_id = ${plantId} and f.message_id in (select id from mail_messages where plant_id = ${plantId} and created_at > now() - interval '14 days')
  `;
  const routes = await sql<{ message_key: string; decision: string; reason: string; original_sender: string; partner_name: string; role: string; question: string; result: { learned?: string[]; orders?: RouteOrder[] } | null; review: string; review_note: string; reviewed_by: string }>`
    select message_key, decision, reason, original_sender, partner_name, role, question, result, review, review_note, reviewed_by from mail_routes where plant_id = ${plantId}
  `;
  const byKey = new Map<string, RouteMail>();
  for (const r of rows) {
    let files: { name?: string; size?: number }[] = [];
    try {
      files = JSON.parse(r.attachments || "[]") as { name?: string; size?: number }[];
    } catch {
      files = [];
    }
    const key = contentKey(r.subject, r.excerpt, files.map((f) => ({ name: f.name ?? "", size: Number(f.size) || 0 })));
    const copy = { messageId: r.id, from: r.from_address, received: r.received };
    const have = byKey.get(key);
    if (have) {
      have.copies.push(copy);
      if (have.filesMissing && stored.some((f) => f.message_id === r.id)) have.filesMissing = false;
      continue;
    }
    const names = files.map((f) => f.name ?? "").filter(Boolean);
    byKey.set(key, { key, subject: r.subject, received: r.received, copies: [copy], files: names, filesMissing: names.length > 0 && !stored.some((f) => f.message_id === r.id), route: null });
  }
  for (const m of byKey.values()) {
    const rt = routes.find((x) => x.message_key === `route:${m.key}`);
    if (rt)
      m.route = {
        decision: rt.decision,
        reason: rt.reason,
        sender: rt.original_sender,
        partner: rt.partner_name,
        role: rt.role,
        question: rt.question,
        learned: rt.result?.learned ?? [],
        orders: rt.result?.orders ?? [],
        review: rt.review,
        reviewNote: rt.review_note,
        reviewedBy: rt.reviewed_by,
      };
  }
  return [...byKey.values()].sort((a, b) => b.received.localeCompare(a.received));
}

/** בדיקה של מייל אחד בניתוב החדש (ובהזמנה — גם הקריאה שלה). אחד לבקשה: ניתוב + קריאה לוקחים עד דקה וחצי */
export const routeOneMail = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: key, context }): Promise<Result<RouteMail>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const mail = (await routeMails(member.plantId)).find((m) => m.key === key);
      if (!mail) throw new MesError("המייל לא נמצא");
      const sql = await getSql();
      const first = mail.copies[0]!;
      const msg = (await sql<{ from_address: string; from_name: string; subject: string; excerpt: string }>`select from_address, from_name, subject, excerpt from mail_messages where id = ${first.messageId} and plant_id = ${member.plantId}`)[0]!;
      // בלי כפילויות ובלי לטעון את התוכן של העותקים שנזרקים (files/mail-file-store.server.ts)
      const { uniqueMailFiles } = await import("@/lib/mes/files/mail-file-store.server");
      const gateFiles = (await uniqueMailFiles(sql, mail.copies.map((c) => c.messageId))).map((f) => ({ name: f.name, mime: f.mime, size: f.size, content: f.content }));
      const { routeMail, recordRoute } = await import("@/lib/mes/mail/route.server");
      const { loadExamples } = await import("@/lib/mes/mail/order-gate.server");
      const route = await routeMail(member.plantId, { from: msg.from_address, fromName: msg.from_name, subject: msg.subject, body: msg.excerpt, files: gateFiles }, await loadExamples(member.plantId));
      if (!route) throw new MesError("ה־AI לא ענה — נסה שוב");
      const orders: RouteOrder[] = [];
      if (route.decision === "order") {
        const { orderFromBody, orderFromFile } = await import("@/lib/mes/mail/ingest");
        const { pickOrderFiles } = await import("@/lib/mes/mail/order-files");
        // אותם קבצים שהקליטה קוראת (order-files.ts): בלי תמונות חתימה ובלי גרפיקה
        const orderFiles = pickOrderFiles(gateFiles).chosen;
        const summary = (file: string, p: Awaited<ReturnType<typeof orderFromBody>> | null, error = ""): RouteOrder => ({
          file,
          customer: p?.customer ?? "",
          taxId: p?.taxId ?? "",
          orderNo: p?.orderNo ?? "",
          lines: p?.lines.length ?? 0,
          first: p?.lines[0] ? [p.lines[0].itemCode, p.lines[0].description, p.lines[0].qty].filter(Boolean).join(" · ") : "",
          due: p?.dueDate ?? "",
          error,
        });
        if (orderFiles.length)
          for (const f of orderFiles) {
            try {
              orders.push(summary(f.name, await orderFromFile(member.plantId, f.content, f.mime, f.name)));
            } catch (e) {
              orders.push(summary(f.name, null, e instanceof Error ? e.message.slice(0, 200) : "לא נקרא"));
            }
          }
        else orders.push(summary("", await orderFromBody(msg.excerpt).catch(() => null)));
      }
      await recordRoute(member.plantId, `route:${mail.key}`, { from: msg.from_address, subject: msg.subject }, route, { learned: route.learned, orders, copies: mail.copies.length });
      return (await routeMails(member.plantId)).find((m) => m.key === key) ?? mail;
    });
  });

/**
 * המנהל מאשר או מתקן את ההחלטה — והמערכת לומדת:
 * ok — נכון · supplier — השולח ספק (לא נבדק כהזמנה) · both — לקוח וגם ספק · order — זו הזמנה של לקוח ·
 * other_topic — לקוח, נושא אחר · not_order — לא הזמנה.
 */
export const reviewRoute = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const verdict = str(o.verdict, 20);
    if (!["ok", "supplier", "both", "order", "other_topic", "not_order"].includes(verdict)) throw new MesError("בחירה לא מוכרת");
    return { key: str(o.key, 80), verdict, note: str(o.note, 300), partnerName: str(o.partnerName, 120).trim() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<RouteMail>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const mail = (await routeMails(member.plantId)).find((m) => m.key === data.key);
      if (!mail) throw new MesError("המייל לא נמצא");
      const sql = await getSql();
      const { notePartner, noteContact, domainOf, isInternal } = await import("@/lib/mes/mail/partners.server");
      const { fileShape } = await import("@/lib/mes/mail/order-gate.server");
      const sender = mail.route?.sender || mail.copies[0]!.from;
      const external = !isInternal(sender);
      // תפקיד השולח: מה שהמנהל אמר. שם — מה שהקליד, השותף שזוהה, או הדומיין
      const role = data.verdict === "supplier" ? "supplier" : data.verdict === "both" ? "both" : data.verdict === "order" || data.verdict === "other_topic" ? "customer" : null;
      const learned: string[] = [];
      if (role && (external || mail.route?.partner || data.partnerName)) {
        const name = data.partnerName || mail.route?.partner || domainOf(sender) || sender;
        const p = await notePartner(member.plantId, { name, domain: external ? domainOf(sender) : "", role, by: "manager" });
        if (p) {
          // בחירה של המנהל גוברת: התפקיד נקבע כפי שנבחר (גם אם היה אחר)
          if (role !== "customer" || p.role === "customer") await sql`update partners set role = ${role}, decided_by = 'manager', updated_at = now() where id = ${p.id} and plant_id = ${member.plantId}`;
          else await sql`update partners set decided_by = 'manager', updated_at = now() where id = ${p.id} and plant_id = ${member.plantId}`;
          if (external) await noteContact(member.plantId, p.id, { email: sender });
          learned.push(`${p.name} — ${role}`);
        }
      }
      // דוגמה לשער: הזמנה — חיובית; לא הזמנה / ספק / נושא אחר — שלילית
      const positive = data.verdict === "order" || (data.verdict === "ok" && mail.route?.decision === "order");
      const kind = data.verdict === "both" ? null : positive ? "positive" : "negative";
      if (kind)
        await sql`
          insert into mail_examples (id, plant_id, kind, message_id, sender, subject, file_shape, note)
          values (${crypto.randomUUID()}, ${member.plantId}, ${kind}, ${mail.copies[0]!.messageId}, ${sender}, ${mail.subject.slice(0, 200)},
                  ${fileShape(mail.files.map((n) => ({ name: n, mime: "" })))}, ${`בדיקת קליטה: ${data.verdict}${data.note ? ` — ${data.note}` : ""}`.slice(0, 200)})
          on conflict (plant_id, message_id, kind) do nothing
        `;
      const updated = await sql`
        update mail_routes set review = ${data.verdict}, review_note = ${[data.note, ...learned].filter(Boolean).join(" · ").slice(0, 300)},
          reviewed_by = ${member.displayName}, reviewed_at = now()
        where plant_id = ${member.plantId} and message_key = ${`route:${mail.key}`} returning id
      `;
      if (!updated.length) throw new MesError("קודם מריצים בדיקה על המייל");
      return (await routeMails(member.plantId)).find((m) => m.key === data.key) ?? mail;
    });
  });
