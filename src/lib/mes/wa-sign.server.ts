/**
 * חתימה על תעודות משלוח בוואטסאפ, ללקוחות (הבעלים 2.12; docs/specs/whatsapp-sign.md, אושר ע״י ה־CTO 2.12; מיגרציה 0328).
 *
 * • קישור אחד לכל חותם (לקוח + איש קשר + נייד), 72 שעות, רק ה־hash במסד. הדף /w/<token> מציג בכל פתיחה את כל התעודות הפתוחות
 *   של הלקוח הזה בלבד (לא רשימה קבועה). קישור חדש לאותו חותם מבטל את הקודם.
 * • שליחה ללקוח = שליחה החוצה: מתג המפעל כבוי כברירת מחדל (wa_sign_settings), ובלעדיו לא נוצר קישור ולא יוצאת הודעה.
 *   ההודעה היא שורה ב־meal_wa_jobs (idem wsign:<link id>) — אותו תור ואותו worker כמו הארוחות והתראות המנהלים; אין תור שני.
 * • חתימה: אותה רשומת POD כמו קישור או נהג (pod_method = 'whatsapp'), הכל או כלום על התעודות שסומנו. כמות חלקית = הפער של הנהג:
 *   pod_gaps, הפקע נשארת פתוחה, משימה למשרד; ו־LOGIX partial דולק במפעל — גם delivered_qty ו־applyPartial. אף פעם לא כותב לחשבשבת.
 * • מגבלות קצב (wa_sign_hits) ויומן (wa_sign_events) לכל פתיחה, חתימה, שליחה וביטול.
 */
import { randomBytes } from "node:crypto";
import { withTransaction, type Sql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import {
  batchDue,
  gapSummary,
  inQuiet,
  LINK_HOURS_DEFAULT,
  maskedPhone,
  messageText,
  PAGE_MAX_DAYS,
  PAGE_MAX_NOTES,
  PARTIAL_REASON,
  phoneTail,
  RATE,
  rateKey,
  readPartial,
  RESEND_MINUTES,
  SIGN_MAX_NOTES,
  waChat,
  waMobile,
  type LineInput,
} from "@/lib/mes/rules/wa-sign";
import { MesError } from "./api/core";

export const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const BY = "וואטסאפ ללקוח";

export type WaSettings = { enabled: boolean; dryRun: boolean; linkHours: number; batchMinutes: number; quietFrom: string; quietTo: string; perSignerDay: number; updatedBy: string; updatedAt: string };

export async function waSettingsOf(sql: Sql, plantId: string): Promise<WaSettings> {
  const r = (await sql<{ enabled: boolean; dry_run: boolean; link_hours: number; batch_minutes: number; quiet_from: string; quiet_to: string; per_signer_day: number; updated_by: string; updated_at: string }>`
    select enabled, dry_run, link_hours, batch_minutes, quiet_from, quiet_to, per_signer_day, updated_by, updated_at::text as updated_at from wa_sign_settings where plant_id = ${plantId}
  `)[0];
  return r
    ? { enabled: r.enabled, dryRun: r.dry_run, linkHours: r.link_hours, batchMinutes: r.batch_minutes, quietFrom: r.quiet_from, quietTo: r.quiet_to, perSignerDay: r.per_signer_day, updatedBy: r.updated_by, updatedAt: r.updated_at }
    : { enabled: false, dryRun: true, linkHours: LINK_HOURS_DEFAULT, batchMinutes: 10, quietFrom: "20:00", quietTo: "07:00", perSignerDay: 3, updatedBy: "", updatedAt: "" };
}

export async function waEvent(sql: Sql, e: { plantId: string; linkId?: string | null; deliveryId?: string | null; action: string; detail?: Record<string, unknown>; ip?: string; agent?: string }) {
  await sql`
    insert into wa_sign_events (id, plant_id, link_id, delivery_id, action, detail, ip, agent)
    values (${crypto.randomUUID()}, ${e.plantId}, ${e.linkId ?? null}, ${e.deliveryId ?? null}, ${e.action}, ${JSON.stringify(e.detail ?? {})}::jsonb, ${(e.ip ?? "").slice(0, 80)}, ${(e.agent ?? "").slice(0, 300)})
  `;
}

/** מוסיף פגיעה לדקה הנוכחית ומחזיר כמה היו בחלון (דקות) — כולל זו */
export async function hit(sql: Sql, key: string, windowMinutes: number): Promise<number> {
  await sql`
    insert into wa_sign_hits (key, bucket, n) values (${key}, date_trunc('minute', now()), 1)
    on conflict (key, bucket) do update set n = wa_sign_hits.n + 1
  `;
  const r = (await sql<{ n: number }>`select coalesce(sum(n), 0)::int as n from wa_sign_hits where key = ${key} and bucket > now() - make_interval(mins => ${windowMinutes})`)[0];
  return Number(r?.n ?? 0);
}

/** החותמים של לקוח: אנשי הקשר שמסומנים "חותם בוואטסאפ" */
export type Signer = { id: string; name: string; role: string; phone: string };
export async function signersOf(sql: Sql, plantId: string, customer: string): Promise<Signer[]> {
  return sql<Signer>`
    select id, name, role, phone from customer_contacts where plant_id = ${plantId} and customer = ${customer} and wa_signer order by created_at, name, id
  `;
}

/** התעודות הפתוחות לחתימה של הלקוח: הונפקו, לא נחתמו, תעודה (לא חיוב ולא רישום H), עד 60 יום, עד 50 */
export async function openNotes(sql: Sql, plantId: string, customer: string) {
  return sql<{ id: string; doc_no: string; doc_date: string | null; lang: string; ship_to: string; pallets: number | null; created_by: string }>`
    select id, doc_no, doc_date::text as doc_date, lang, split_part(ship_address, E'\n', 1) as ship_to, pallets, created_by
    from deliveries
    where plant_id = ${plantId} and customer = ${customer} and status = 'issued' and pod_name = '' and kind = 'note' and doc_no not like 'H%'
      and coalesce(issued_at, created_at) > now() - make_interval(days => ${PAGE_MAX_DAYS})
    order by coalesce(issued_at, created_at) desc, doc_no desc
    limit ${PAGE_MAX_NOTES}
  `;
}

/** ביטול קישורים חיים. where: איש קשר אחד, כל הלקוח, או כל המפעל */
export async function revokeLinks(sql: Sql, plantId: string, scope: { contactId?: string; customer?: string }, reason: string, by: string): Promise<number> {
  const rows = await sql<{ id: string }>`
    update wa_sign_links set revoked_at = now(), revoked_reason = ${reason.slice(0, 200)}
    where plant_id = ${plantId} and revoked_at is null
      and (${scope.contactId ?? null}::text is null or contact_id = ${scope.contactId ?? null})
      and (${scope.customer ?? null}::text is null or customer = ${scope.customer ?? null})
    returning id
  `;
  for (const r of rows) await waEvent(sql, { plantId, linkId: r.id, action: "revoke", detail: { reason, by } });
  return rows.length;
}

const newToken = () => randomBytes(32).toString("base64url");

export type SendResult = { customer: string; sent: { name: string; tail: string }[]; skipped: { name: string; reason: string }[]; error: string };

/**
 * שליחה ללקוח: קישור חדש לכל חותם (או לחותמים שנבחרו), והודעה אחת לכל אחד. origin 'issue' — אוטומטית (שעות שקט, מכסה יומית);
 * 'office' — מהמשרד, מיד. בלי מתג המפעל, בלי הסימון בכרטיס או בלי תעודה פתוחה — לא נשלח דבר.
 * Call it with a transaction's sql (audit 10.12 #22): per signer it revokes the old link, writes the new one and queues the message,
 * and those must land together. Both callers do: waSignSend (api/wa-sign.ts) and flushPending, one transaction per customer.
 */
export async function sendForCustomer(
  sql: Sql,
  o: { plantId: string; customer: string; contactIds?: string[]; origin: "issue" | "office"; by: string; origin_url: string; now?: Date; resend?: boolean },
): Promise<SendResult> {
  const now = o.now ?? new Date();
  const out: SendResult = { customer: o.customer, sent: [], skipped: [], error: "" };
  const s = await waSettingsOf(sql, o.plantId);
  if (!s.enabled) return { ...out, error: "השליחה ללקוחות בוואטסאפ כבויה במפעל" };
  const card = (await sql<{ notes_wa_sign: boolean }>`select notes_wa_sign from customers where plant_id = ${o.plantId} and name = ${o.customer} limit 1`)[0];
  if (!card?.notes_wa_sign) return { ...out, error: "הלקוח לא מסומן \"חותם בוואטסאפ\"" };
  const notes = await openNotes(sql, o.plantId, o.customer);
  if (!notes.length) return { ...out, error: "אין ללקוח תעודות פתוחות לחתימה" };
  let signers = await signersOf(sql, o.plantId, o.customer);
  if (o.contactIds?.length) signers = signers.filter((c) => o.contactIds!.includes(c.id));
  if (!signers.length) return { ...out, error: "אין חותמים בכרטיס הלקוח" };
  const lang = notes.every((n) => n.lang === "en") ? "en" : "he";
  for (const c of signers) {
    const mobile = waMobile(c.phone);
    if (!mobile) {
      out.skipped.push({ name: c.name, reason: "אין מספר נייד ישראלי תקין" });
      continue;
    }
    const last = (await sql<{ created_at: string }>`
      select created_at::text as created_at from wa_sign_links where plant_id = ${o.plantId} and contact_id = ${c.id} order by created_at desc limit 1
    `)[0];
    if (o.origin === "office" && last && !o.resend && now.getTime() - Date.parse(last.created_at) < RESEND_MINUTES * 60_000) {
      out.skipped.push({ name: c.name, reason: `נשלח לפני פחות מ־${RESEND_MINUTES} דקות` });
      continue;
    }
    if (o.origin === "issue") {
      const today = (await sql<{ n: number }>`
        select count(*)::int as n from wa_sign_links where plant_id = ${o.plantId} and contact_id = ${c.id} and origin = 'issue' and created_at > now() - interval '24 hours'
      `)[0];
      if (Number(today?.n ?? 0) >= s.perSignerDay) {
        out.skipped.push({ name: c.name, reason: "הגיע למכסה היומית; הקישור הקיים מציג גם את התעודות החדשות" });
        continue;
      }
    }
    const token = newToken();
    const id = crypto.randomUUID();
    const expires = new Date(now.getTime() + s.linkHours * 3_600_000);
    await sql`
      update wa_sign_links set revoked_at = now(), revoked_reason = 'נשלח קישור חדש'
      where plant_id = ${o.plantId} and contact_id = ${c.id} and revoked_at is null
    `;
    await sql`
      insert into wa_sign_links (id, plant_id, customer, contact_id, phone_tail, signer_name, token_hash, origin, created_by_name, expires_at)
      values (${id}, ${o.plantId}, ${o.customer}, ${c.id}, ${phoneTail(mobile)}, ${c.name}, ${await hashToken(token)}, ${o.origin}, ${o.by}, ${expires.toISOString()}::timestamptz)
    `;
    const body = messageText({ lang, signer: c.name, customer: o.customer, docNos: notes.map((n) => docLabel(n.doc_no)), url: `${o.origin_url}/w/${token}`, expires });
    const job = crypto.randomUUID();
    await sql`
      insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at)
      values (${job}, ${o.plantId}, 'send_text', ${waChat(mobile)}, ${body}, ${`wsign:${id}`}, ${s.dryRun}, now())
      on conflict (plant_id, idem) do nothing
    `;
    await sql`update wa_sign_links set wa_job_id = ${job} where id = ${id}`;
    await waEvent(sql, { plantId: o.plantId, linkId: id, action: "send", detail: { origin: o.origin, by: o.by, tail: phoneTail(mobile), notes: notes.map((n) => n.id), dryRun: s.dryRun } });
    for (const n of notes) {
      await sql`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${o.plantId}, ${n.id}, 'note', ${`נשלח לחתימה בוואטסאפ ל־${c.name} · ${maskedPhone(phoneTail(mobile))}${s.dryRun ? " (מצב ניסיון, לא נשלח בפועל)" : ""}`}, ${o.by})
      `;
    }
    out.sent.push({ name: c.name, tail: phoneTail(mobile) });
  }
  if (!out.sent.length && !out.error) out.error = out.skipped.map((k) => `${k.name}: ${k.reason}`).join(" · ") || "לא נשלח";
  return out;
}

/** אחרי הנפקה: לקוח שחותם בוואטסאפ, ושולח בהנפקה, נכנס לתור האיחוד. כבוי במפעל — כלום */
export async function onNoteIssued(sql: Sql, plantId: string, deliveryId: string): Promise<"queued" | "off"> {
  const s = await waSettingsOf(sql, plantId);
  if (!s.enabled) return "off";
  const doc = (await sql<{ customer: string }>`
    select d.customer from deliveries d join customers c on c.plant_id = d.plant_id and c.name = d.customer
    where d.id = ${deliveryId} and d.plant_id = ${plantId} and d.status = 'issued' and d.kind = 'note' and d.doc_no not like 'H%' and c.notes_wa_sign and c.notes_wa_when = 'issue'
    limit 1
  `)[0];
  if (!doc) return "off";
  await sql`insert into wa_sign_pending (delivery_id, plant_id, customer) values (${deliveryId}, ${plantId}, ${doc.customer}) on conflict (delivery_id) do nothing`;
  return "queued";
}

/** a history row on each note of the customer that waits in the queue (up to the batch's last issue), before the queue drops them */
async function queueTrouble(tx: Sql, g: { plant_id: string; customer: string; last: string }, detail: string): Promise<void> {
  const notes = await tx<{ delivery_id: string }>`
    select delivery_id from wa_sign_pending where plant_id = ${g.plant_id} and customer = ${g.customer} and issued_at <= ${g.last}::timestamptz
  `;
  for (const n of notes) {
    await tx`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${g.plant_id}, ${n.delivery_id}, 'note', ${detail.slice(0, 500)}, ${BY})
    `;
  }
}

/** תור האיחוד: לקוח שעבר חלון האיחוד מההנפקה האחרונה שלו, ולא בשעות שקט — הודעה אחת */
export async function flushPending(sql: Sql, origin_url: string, now = new Date()): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const groups = await sql<{ plant_id: string; customer: string; last: string }>`
    select p.plant_id, p.customer, max(p.issued_at)::text as last from wa_sign_pending p
    join wa_sign_settings s on s.plant_id = p.plant_id and s.enabled
    group by p.plant_id, p.customer
  `;
  for (const g of groups) {
    const key = `${g.plant_id}:${g.customer.length}`;
    try {
      const s = await waSettingsOf(sql, g.plant_id);
      if (!batchDue(new Date(g.last), now, s.batchMinutes) || inQuiet(now, s.quietFrom, s.quietTo)) continue;
      // one customer = one transaction (audit 10.12 #22): the old link's revoke, the new link, the message and the queue's delete
      // land together. A failure in the middle no longer leaves a signer with a revoked link and a new one that was never sent
      const r = await withTransaction(async (tx) => {
        const sent = await sendForCustomer(tx, { plantId: g.plant_id, customer: g.customer, origin: "issue", by: BY, origin_url, now });
        // nothing went out (no signers, no valid mobile, daily cap…): each waiting note says why before it leaves the queue (#9)
        if (!sent.sent.length) await queueTrouble(tx, g, `לא נשלח לחתימה בוואטסאפ: ${sent.error || "לא נשלח"}`);
        await tx`delete from wa_sign_pending where plant_id = ${g.plant_id} and customer = ${g.customer} and issued_at <= ${g.last}::timestamptz`;
        return sent;
      });
      out[key] = r.sent.length ? `sent ${r.sent.length}` : r.error.slice(0, 60);
    } catch (error) {
      // one customer that fails doesn't stop the others (audit 10.12 #9): its notes say so, it leaves the queue, and it is reported
      out[key] = `failed: ${error instanceof Error ? error.message : String(error)}`.slice(0, 80);
      try {
        await withTransaction(async (tx) => {
          await queueTrouble(tx, g, `השליחה לחתימה בוואטסאפ נכשלה: ${error instanceof Error ? error.message : String(error)}. שולחים מהמשרד ("שליחה לחתימה בוואטסאפ")`);
          await tx`delete from wa_sign_pending where plant_id = ${g.plant_id} and customer = ${g.customer} and issued_at <= ${g.last}::timestamptz`;
        });
      } catch (e) {
        console.error("[wa-sign] the failed customer stays in the queue", e);
      }
      await import("@/lib/error-report/report.server").then((m) => m.reportServerError(error)).catch(() => undefined);
    }
  }
  await sql`delete from wa_sign_hits where bucket < now() - interval '1 day'`;
  return out;
}

export type WaLink = { id: string; plant_id: string; customer: string; contact_id: string; phone_tail: string; signer_name: string; expires_at: string; hash: string };

/** הקישור החי לפי הטוקן, או null (שגוי, פג, בוטל, או שהמתג במפעל כבוי) */
export async function liveLink(sql: Sql, token: string): Promise<WaLink | null> {
  if (!TOKEN.test(token)) return null;
  const hash = await hashToken(token);
  const r = (await sql<Omit<WaLink, "hash">>`
    select l.id, l.plant_id, l.customer, l.contact_id, l.phone_tail, l.signer_name, l.expires_at::text as expires_at
    from wa_sign_links l join wa_sign_settings s on s.plant_id = l.plant_id and s.enabled
    where l.token_hash = ${hash} and l.revoked_at is null and l.expires_at > now()
  `)[0];
  return r ? { ...r, hash } : null;
}

export type WaPageNote = { id: string; docNo: string; date: string; shipTo: string; pallets: number | null; lines: { lineId: string; item: string; description: string; qty: number }[] };
export type WaPage = { customer: string; signer: string; phone: string; expiresAt: string; lang: "he" | "en"; notes: WaPageNote[]; recent: { docNo: string; signer: string; at: string }[] };

export async function pageOf(sql: Sql, link: WaLink): Promise<WaPage> {
  const notes = await openNotes(sql, link.plant_id, link.customer);
  const lines = notes.length
    ? await sql<{ id: string; delivery_id: string; item_code: string; description: string; qty: number }>`
        select l.id, l.delivery_id, l.item_code, l.description, l.qty from delivery_lines l join deliveries d on d.id = l.delivery_id
        where d.plant_id = ${link.plant_id} and l.delivery_id = any(${notes.map((n) => n.id)}::text[]) order by l.item_code, l.id
      `
    : [];
  // נחתמו בקישור הזה ב־24 השעות האחרונות — אפורות בתחתית הדף
  const recent = await sql<{ doc_no: string; pod_signer: string; at: string }>`
    select d.doc_no, d.pod_signer, d.pod_signed_at::text as at from wa_sign_events e join deliveries d on d.id = e.delivery_id
    where e.plant_id = ${link.plant_id} and d.plant_id = ${link.plant_id} and e.link_id = ${link.id} and e.action = 'sign' and e.created_at > now() - interval '24 hours' and d.customer = ${link.customer}
    order by e.created_at desc limit 20
  `;
  return {
    customer: link.customer,
    signer: link.signer_name,
    phone: maskedPhone(link.phone_tail),
    expiresAt: link.expires_at,
    lang: notes.length && notes.every((n) => n.lang === "en") ? "en" : "he",
    notes: notes.map((n) => ({
      id: n.id,
      docNo: docLabel(n.doc_no),
      date: n.doc_date ?? "",
      shipTo: n.ship_to,
      pallets: n.pallets === null ? null : Number(n.pallets),
      lines: lines.filter((l) => l.delivery_id === n.id).map((l) => ({ lineId: l.id, item: l.item_code, description: l.description, qty: Number(l.qty) })),
    })),
    recent: recent.map((r) => ({ docNo: docLabel(r.doc_no), signer: r.pod_signer, at: r.at ?? "" })),
  };
}

export type SignInput = { signer: string; png: string; notes: { id: string; lines: LineInput[]; note: string }[] };

/**
 * החתימה עצמה, בתוך טרנזקציה: הכל או כלום על התעודות שסומנו. refs — הפניות ה־Blob לכל תעודה (הועלו לפני הטרנזקציה).
 * תעודה שלא של הלקוח הזה, שנסגרה בינתיים או שאינה פתוחה — עוצרת הכל ונקראת בשמה (או "לא נמצאה").
 */
export async function signCore(sql: Sql, link: WaLink, input: SignInput, refs: Map<string, string>, from: { ip: string; agent: string }): Promise<{ signed: string[]; gaps: number }> {
  if (!input.notes.length) throw new MesError("מסמנים לפחות תעודה אחת");
  if (input.notes.length > SIGN_MAX_NOTES) throw new MesError(`עד ${SIGN_MAX_NOTES} תעודות בחתימה אחת`);
  const ids = input.notes.map((n) => n.id);
  if (new Set(ids).size !== ids.length) throw new MesError("תעודה מופיעה פעמיים");
  // נעילה ובדיקה: רק תעודות פתוחות של הלקוח של הקישור, באותו מפעל
  const docs = await sql<{ id: string; doc_no: string; created_by: string }>`
    select id, doc_no, created_by from deliveries
    where id = any(${ids}::text[]) and plant_id = ${link.plant_id} and customer = ${link.customer} and status = 'issued' and pod_name = '' and kind = 'note' and doc_no not like 'H%'
    for update
  `;
  if (docs.length !== ids.length) {
    // לא מספרים אם התעודה קיימת אצל לקוח אחר: רק שהיא לא פתוחה כאן
    const mine = await sql<{ id: string; doc_no: string }>`select id, doc_no from deliveries where id = any(${ids}::text[]) and plant_id = ${link.plant_id} and customer = ${link.customer}`;
    const missing = ids.filter((id) => !docs.some((d) => d.id === id));
    const named = missing.map((id) => mine.find((m) => m.id === id)).filter(Boolean).map((m) => docLabel(m!.doc_no));
    throw new MesError(named.length ? `התעודה ${named.join(", ")} כבר לא פתוחה לחתימה. הרשימה התעדכנה, מסמנים שוב` : "התעודה לא נמצאה");
  }
  const logix = await (await import("@/lib/mes/logix-partial.server")).logixSettingsOf(sql, link.plant_id);
  const { applyPartial } = await import("@/lib/mes/logix-partial.server");
  const { afterSigned } = await import("@/lib/mes/api/delivery");
  const signed: string[] = [];
  let gapCount = 0;
  const many = input.notes.length;
  const tail = maskedPhone(link.phone_tail);
  for (const n of input.notes) {
    const doc = docs.find((d) => d.id === n.id)!;
    const label = docLabel(doc.doc_no);
    const sent = (await sql<{ id: string; item_code: string; qty: number }>`select id, item_code, qty from delivery_lines where delivery_id = ${doc.id} order by item_code, id`).map((l) => ({ lineId: l.id, item: l.item_code, qty: Number(l.qty) }));
    const partial = readPartial(sent, n.lines);
    if (partial.error) throw new MesError(`${label}: ${partial.error}`);
    const gaps = partial.gaps.map(({ item, sent: s, received, reason }) => ({ item, sent: s, received, reason }));
    const ref = refs.get(doc.id) ?? input.png;
    await sql`
      update deliveries
      set pod_name = ${`חתימה בוואטסאפ · ${input.signer}`}, pod_mime = 'image/png', pod_data = ${ref}, pod_signer = ${input.signer}, pod_signed_at = now(), pod_method = 'whatsapp',
          pod_device_id = null, pod_gaps = ${JSON.stringify(gaps)}::jsonb, status = 'shipped', shipped_at = now(), shipped_by_name = ${`${BY} · ${tail}`}
      where id = ${doc.id}
    `;
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${link.plant_id}, ${doc.id}, 'ship', ${`נחתמה בוואטסאפ ע״י ${input.signer} · ${tail}${input.signer !== link.signer_name ? ` (הקישור נשלח ל־${link.signer_name})` : ""}${many > 1 ? ` (חתימה אחת על ${many} תעודות)` : ""}`}, ${BY})
    `;
    if (n.note.trim()) {
      await sql`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${link.plant_id}, ${doc.id}, 'note', ${`הערת הלקוח בחתימה: ${n.note.trim()}`.slice(0, 600)}, ${BY})
      `;
    }
    await waEvent(sql, { plantId: link.plant_id, linkId: link.id, deliveryId: doc.id, action: "sign", detail: { signer: input.signer, many, gaps: gaps.length }, ...from });
    if (gaps.length) {
      gapCount += gaps.length;
      // LOGIX partial דולק במפעל: הכמות שנמסרה נרשמת על השורה, והיתרה חוזרת למלאי (כמו "מסירה חלקית" של הנהג). trial / כבוי — רק הפער
      if (logix.mode === "on") {
        for (const g of partial.gaps) {
          await sql`update delivery_lines set delivered_qty = ${g.received}, delivered_reason = ${PARTIAL_REASON[g.waReason]}, delivered_by = ${BY} where id = ${g.lineId} and delivery_id = ${doc.id} and delivered_at is null`;
        }
      }
      await applyPartial(sql, link.plant_id, doc.created_by, BY, doc.id);
      const summary = gapSummary(gaps);
      await sql`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${link.plant_id}, ${doc.id}, 'note', ${`פער בקבלה: ${summary}`.slice(0, 600)}, ${BY})
      `;
      await sql`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
        values (${crypto.randomUUID()}, ${link.plant_id}, ${`פער בחתימת לקוח בוואטסאפ: ${label}`.slice(0, 300)}, ${`${link.customer}, חתם ${input.signer} (${tail}). ${summary}. הפקע נשארה פתוחה.`.slice(0, 2000)}, 'todo', 'high', 'admin', ${israelYmd()}::date, ${israelYmd()}::date)
      `;
      await waEvent(sql, { plantId: link.plant_id, linkId: link.id, deliveryId: doc.id, action: "partial", detail: { gaps } });
    } else {
      const closed = await afterSigned(link.plant_id, doc.created_by, doc, "נחתמה בוואטסאפ", sql, BY);
      await sql`update deliveries set pod_closed_wos = ${JSON.stringify(closed.ids)}::jsonb where id = ${doc.id}`;
    }
    await sql`delete from wa_sign_pending where delivery_id = ${doc.id}`;
    signed.push(label);
  }
  return { signed, gaps: gapCount };
}

/** "יש בעיה" מהדף: משימה אחת למשרד, התעודות נשארות פתוחות */
export async function problemCore(sql: Sql, link: WaLink, text: string, ids: string[], from: { ip: string; agent: string }): Promise<void> {
  const notes = await openNotes(sql, link.plant_id, link.customer);
  const chosen = ids.length ? notes.filter((n) => ids.includes(n.id)) : notes;
  const day = israelYmd();
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
    values (${crypto.randomUUID()}, ${link.plant_id}, ${`בעיה מהלקוח בוואטסאפ: ${chosen.map((n) => docLabel(n.doc_no)).join(", ") || "—"} · ${link.customer}`.slice(0, 300)}, ${`${link.signer_name} (${maskedPhone(link.phone_tail)}): ${text}`.slice(0, 2000)}, 'todo', 'high', 'admin', ${day}::date, ${day}::date)
  `;
  for (const n of chosen) {
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${link.plant_id}, ${n.id}, 'note', ${`הלקוח דיווח על בעיה בוואטסאפ: ${text}`.slice(0, 600)}, ${BY})
    `;
  }
  await waEvent(sql, { plantId: link.plant_id, linkId: link.id, action: "problem", detail: { text: text.slice(0, 500), notes: chosen.map((n) => n.id) }, ...from });
}

/** מה המשרד רואה בתעודה: נשלח למי ומתי, נפתח, נחתם — מהיומן */
export type WaNoteState = { at: string; action: string; who: string; phone: string }[];
export async function noteState(sql: Sql, plantId: string, deliveryId: string): Promise<WaNoteState> {
  const rows = await sql<{ at: string; action: string; signer_name: string; phone_tail: string; detail: Record<string, unknown> }>`
    select e.created_at::text as at, e.action, coalesce(l.signer_name, '') as signer_name, coalesce(l.phone_tail, '') as phone_tail, e.detail
    from wa_sign_events e left join wa_sign_links l on l.id = e.link_id
    where e.plant_id = ${plantId} and (e.delivery_id = ${deliveryId} or (e.action = 'send' and e.detail -> 'notes' ? ${deliveryId}) or (e.action = 'open' and e.link_id in (
      select link_id from wa_sign_events where plant_id = ${plantId} and action = 'send' and detail -> 'notes' ? ${deliveryId})))
    order by e.created_at
    limit 50
  `;
  return rows.map((r) => ({ at: r.at, action: r.action, who: r.action === "sign" ? String(r.detail.signer ?? r.signer_name) : r.signer_name, phone: maskedPhone(r.phone_tail) }));
}

/** מגבלות הקצב לדף. מחזיר שגיאה בעברית כשעבר, אחרת "" */
export async function rateCheck(sql: Sql, kind: "view" | "sign", hash: string): Promise<string> {
  const n = await hit(sql, kind === "view" ? rateKey.view(hash) : rateKey.sign(hash), 60);
  const max = kind === "view" ? RATE.viewPerHour : RATE.signPerHour;
  return n > max ? "יותר מדי ניסיונות. נסו שוב בעוד כמה דקות" : "";
}
export async function badTokenHit(sql: Sql, ip: string): Promise<boolean> {
  return (await hit(sql, rateKey.bad(ip), 10)) > RATE.badPer10Min;
}
