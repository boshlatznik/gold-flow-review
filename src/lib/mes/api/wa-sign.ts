/**
 * פעולות השרת של החתימה בוואטסאפ (docs/specs/whatsapp-sign.md). הלוגיקה ב־wa-sign.server.ts, הכללים ב־rules/wa-sign.ts.
 * דף הלקוח (/w/<token>) — בלי התחברות: הטוקן הוא ההרשאה, ובכל קריאה נבדק מחדש מול הלקוח שלו. המשרד — מנהל; המתג של המפעל — בעלים בלבד.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { isHm, isWaReason, waMobile } from "@/lib/mes/rules/wa-sign";
import type { DeliveryDoc } from "./delivery";
import { MesError, obj, requireManager, requireMember, requireRole, settle, str, type Result } from "./core";
import type { SendResult, WaNoteState, WaPage, WaSettings } from "@/lib/mes/wa-sign.server";

// .server modules load inside the handlers, never at the top (TanStack Start import protection)
const server = () => import("@/lib/mes/wa-sign.server");
const clientIpServer = () => import("@/lib/auth/client-ip.server");
const MAX_PNG = 400_000;

async function siteOrigin(): Promise<string> {
  try {
    const { getRequestUrl } = await import("@tanstack/react-start/server");
    return getRequestUrl().origin;
  } catch {
    return "https://gold-mes.vercel.app";
  }
}

/** הטוקן → הקישור החי, עם מגבלות הקצב. null = הקישור לא פעיל (בלי לספר למה) */
async function linkFor(token: string, kind: "view" | "sign") {
  const s = await server();
  const sql = await getSql();
  const from = (await clientIpServer()).requestOrigin();
  const link = await s.liveLink(sql, token);
  if (!link) {
    if (await s.badTokenHit(sql, from.ip)) throw new MesError("יותר מדי ניסיונות. נסו שוב בעוד כמה דקות");
    return null;
  }
  const limited = await s.rateCheck(sql, kind, link.hash);
  if (limited) {
    await s.waEvent(sql, { plantId: link.plant_id, linkId: link.id, action: "rate_limited", detail: { kind }, ...from });
    throw new MesError(limited);
  }
  return { s, sql, link, from };
}

export const waSignView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 80) }))
  .handler(async ({ data }): Promise<Result<WaPage | null>> => {
    return settle(async () => {
      const got = await linkFor(data.token, "view");
      if (!got) return null;
      const { s, sql, link, from } = got;
      const first = await sql`update wa_sign_links set opened_at = coalesce(opened_at, now()), last_seen_at = now() where id = ${link.id} and plant_id = ${link.plant_id} and opened_at is null returning id`;
      if (first.length) await s.waEvent(sql, { plantId: link.plant_id, linkId: link.id, action: "open", ...from });
      else await sql`update wa_sign_links set last_seen_at = now() where id = ${link.id} and plant_id = ${link.plant_id}`;
      return s.pageOf(sql, link);
    });
  });

/** התעודה עצמה (העתק, בלי מחירים ובלי מה שפנימי), רק אם היא אחת התעודות הפתוחות של הלקוח של הקישור */
export const waSignDoc = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { token: str(o.token, 80), id: str(o.id, 80) };
  })
  .handler(async ({ data }): Promise<Result<DeliveryDoc | null>> => {
    return settle(async () => {
      const got = await linkFor(data.token, "view");
      if (!got) return null;
      const { s, sql, link, from } = got;
      const open = await s.openNotes(sql, link.plant_id, link.customer);
      if (!open.some((n) => n.id === data.id)) return null;
      await s.waEvent(sql, { plantId: link.plant_id, linkId: link.id, deliveryId: data.id, action: "doc_open", ...from });
      const { readDelivery } = await import("./delivery");
      const { publicNote } = await import("./sign-link");
      const { loadDocProfile } = await import("@/lib/mes/plant-profile.server");
      const [note, plant] = await Promise.all([readDelivery({ plantId: link.plant_id } as Parameters<typeof readDelivery>[0], data.id), loadDocProfile(sql, link.plant_id, { inline: true })]);
      return publicNote(note, plant);
    });
  });

function readNotes(v: unknown) {
  if (!Array.isArray(v)) return [];
  return v.slice(0, 30).map((n) => {
    const o = obj(n);
    const lines = Array.isArray(o.lines)
      ? o.lines.slice(0, 80).map((l) => {
          const x = obj(l);
          return { lineId: str(x.lineId, 80), received: Number(x.received), reason: isWaReason(x.reason) ? x.reason : "" };
        })
      : [];
    return { id: str(o.id, 80), lines, note: str(o.note, 500) };
  });
}

export const waSignSubmit = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { token: str(o.token, 80), signer: str(o.signer, 120).trim(), png: str(o.png, MAX_PNG + 1), notes: readNotes(o.notes) };
  })
  .handler(async ({ data }): Promise<Result<{ signed: string[]; gaps: number }>> => {
    return settle(async () => {
      if (!data.signer) throw new MesError("כותבים שם מלא");
      if (!data.png || data.png.length > MAX_PNG || !/^[A-Za-z0-9+/=]+$/.test(data.png)) throw new MesError("צריך לחתום, באצבע או בעכבר");
      const got = await linkFor(data.token, "sign");
      if (!got) throw new MesError("הקישור כבר לא פעיל");
      const { s, link, from } = got;
      // העלאת החתימה ל־Blob לפני העסקה (כמו signByLink): הפניה לכל תעודה; כשל — האובייקטים נמחקים
      const pod = await import("@/lib/mes/files/pod-store.server");
      const refs = new Map<string, string>();
      for (const n of data.notes.slice(0, 20)) if (n.id) refs.set(n.id, await pod.storePod(link.plant_id, n.id, data.png));
      try {
        return await withTransaction((sql) => s.signCore(sql, link, { signer: data.signer, png: data.png, notes: data.notes }, refs, from));
      } catch (e) {
        await pod.discardPod([...refs.values()]);
        throw e;
      }
    });
  });

export const waSignProblem = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { token: str(o.token, 80), text: str(o.text, 500).trim(), ids: Array.isArray(o.ids) ? o.ids.slice(0, 50).map((v) => str(v, 80)).filter(Boolean) : [] };
  })
  .handler(async ({ data }): Promise<Result<boolean>> => {
    return settle(async () => {
      if (!data.text) throw new MesError("כותבים מה הבעיה");
      const got = await linkFor(data.token, "sign");
      if (!got) throw new MesError("הקישור כבר לא פעיל");
      await withTransaction((sql) => got.s.problemCore(sql, got.link, data.text, data.ids, got.from));
      return true;
    });
  });

// ── המשרד ──

export const waSignSettings = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<WaSettings & { canEdit: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const s = await (await server()).waSettingsOf(await getSql(), member.plantId);
      let canEdit = true;
      try {
        requireRole(member, "owner");
      } catch {
        canEdit = false;
      }
      return { ...s, canEdit };
    });
  });

/** המתג של המפעל והכיוונונים — בעלים בלבד. כיבוי המתג מבטל את כל הקישורים החיים */
export const waSignSettingsSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const int = (v: unknown, lo: number, hi: number, d: number) => (Number.isInteger(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
    return {
      enabled: o.enabled === true,
      dryRun: o.dryRun !== false,
      linkHours: int(o.linkHours, 4, 72, 72),
      batchMinutes: int(o.batchMinutes, 0, 60, 10),
      quietFrom: isHm(o.quietFrom) ? o.quietFrom : "20:00",
      quietTo: isHm(o.quietTo) ? o.quietTo : "07:00",
      perSignerDay: int(o.perSignerDay, 1, 20, 3),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const s = await server();
      await withTransaction(async (sql) => {
        await sql`
          insert into wa_sign_settings (plant_id, enabled, dry_run, link_hours, batch_minutes, quiet_from, quiet_to, per_signer_day, updated_by, updated_at)
          values (${member.plantId}, ${data.enabled}, ${data.dryRun}, ${data.linkHours}, ${data.batchMinutes}, ${data.quietFrom}, ${data.quietTo}, ${data.perSignerDay}, ${member.displayName}, now())
          on conflict (plant_id) do update set enabled = excluded.enabled, dry_run = excluded.dry_run, link_hours = excluded.link_hours, batch_minutes = excluded.batch_minutes,
            quiet_from = excluded.quiet_from, quiet_to = excluded.quiet_to, per_signer_day = excluded.per_signer_day, updated_by = excluded.updated_by, updated_at = now()
        `;
        if (!data.enabled) {
          await s.revokeLinks(sql, member.plantId, {}, "השליחה ללקוחות כובתה במפעל", member.displayName);
          await sql`delete from wa_sign_pending where plant_id = ${member.plantId}`;
        }
      });
      return true;
    });
  });

export type WaCustomerSigner = { id: string; name: string; role: string; phone: string; last: { at: string; opened: string; signed: number; live: boolean } | null };
export type WaCustomer = { on: boolean; when: "issue" | "office"; signers: WaCustomerSigner[]; plantOn: boolean };

export const waSignCustomer = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ customer: str(obj(input).customer, 200) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<WaCustomer>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const s = await server();
      const card = (await sql<{ notes_wa_sign: boolean; notes_wa_when: string }>`select notes_wa_sign, notes_wa_when from customers where plant_id = ${member.plantId} and name = ${data.customer} limit 1`)[0];
      const signers = await s.signersOf(sql, member.plantId, data.customer);
      const out: WaCustomerSigner[] = [];
      for (const c of signers) {
        const l = (await sql<{ id: string; at: string; opened: string | null; live: boolean }>`
          select id, created_at::text as at, opened_at::text as opened, (revoked_at is null and expires_at > now()) as live
          from wa_sign_links where plant_id = ${member.plantId} and contact_id = ${c.id} order by created_at desc limit 1
        `)[0];
        const signed = l ? Number((await sql<{ n: number }>`select count(*)::int as n from wa_sign_events where link_id = ${l.id} and action = 'sign'`)[0]?.n ?? 0) : 0;
        out.push({ ...c, last: l ? { at: l.at, opened: l.opened ?? "", signed, live: l.live } : null });
      }
      return { on: Boolean(card?.notes_wa_sign), when: card?.notes_wa_when === "office" ? "office" : "issue", signers: out, plantOn: (await s.waSettingsOf(sql, member.plantId)).enabled };
    });
  });

/**
 * הכרטיס: "חותם בוואטסאפ", מתי לשלוח, והחותמים (אנשי קשר של הלקוח עם הסימון). בלי חותם עם נייד תקין אי אפשר להדליק.
 * חותם שהוסר, שהמספר שלו השתנה, או כיבוי התיבה — הקישורים החיים שלו מתבטלים מיד.
 */
export const waSignCustomerSave = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const signers = Array.isArray(o.signers)
      ? o.signers.slice(0, 20).map((v) => {
          const x = obj(v);
          return { id: str(x.id, 80), name: str(x.name, 120).trim(), role: str(x.role, 80).trim(), phone: str(x.phone, 40).trim() };
        })
      : [];
    return { customer: str(o.customer, 200), on: o.on === true, when: o.when === "office" ? ("office" as const) : ("issue" as const), signers };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      for (const c of data.signers) {
        if (!c.name) throw new MesError("לכל חותם צריך שם");
        if (!waMobile(c.phone)) throw new MesError(`${c.name}: צריך מספר נייד ישראלי (05X-XXXXXXX)`);
      }
      if (data.on && !data.signers.length) throw new MesError("כדי לחתום בוואטסאפ צריך לפחות חותם אחד עם נייד");
      const s = await server();
      await withTransaction(async (sql) => {
        const card = (await sql<{ id: string }>`select id from customers where plant_id = ${member.plantId} and name = ${data.customer} limit 1 for update`)[0];
        if (!card) throw new MesError("הלקוח לא נמצא");
        await sql`update customers set notes_wa_sign = ${data.on}, notes_wa_when = ${data.when} where id = ${card.id}`;
        const before = await s.signersOf(sql, member.plantId, data.customer);
        const keep = new Set<string>();
        for (const c of data.signers) {
          const old = c.id ? before.find((b) => b.id === c.id) : undefined;
          if (old) {
            keep.add(old.id);
            if (waMobile(old.phone) !== waMobile(c.phone)) await s.revokeLinks(sql, member.plantId, { contactId: old.id }, "מספר הנייד של החותם השתנה", member.displayName);
            await sql`update customer_contacts set name = ${c.name}, role = ${c.role}, phone = ${c.phone} where id = ${old.id} and plant_id = ${member.plantId}`;
          } else {
            const id = crypto.randomUUID();
            keep.add(id);
            await sql`insert into customer_contacts (id, plant_id, customer, name, role, email, phone, wa_signer) values (${id}, ${member.plantId}, ${data.customer}, ${c.name}, ${c.role}, '', ${c.phone}, true)`;
          }
        }
        for (const b of before) {
          if (keep.has(b.id)) continue;
          // איש הקשר נשאר (אולי הוא גם איש קשר להצעות מחיר); רק הסימון יורד
          await sql`update customer_contacts set wa_signer = false where id = ${b.id} and plant_id = ${member.plantId}`;
          await s.revokeLinks(sql, member.plantId, { contactId: b.id }, "החותם הוסר מהכרטיס", member.displayName);
        }
        if (!data.on) {
          await s.revokeLinks(sql, member.plantId, { customer: data.customer }, "הלקוח כבר לא חותם בוואטסאפ", member.displayName);
          await sql`delete from wa_sign_pending where plant_id = ${member.plantId} and customer = ${data.customer}`;
        }
      });
      return true;
    });
  });

/** "שליחה לחתימה בוואטסאפ" מהמשרד: לתעודות שסומנו, הודעה לכל לקוח (קישור אחד לכל חותם). contacts — לכל לקוח, מי מקבל */
export const waSignSend = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const contacts = obj(o.contacts);
    return {
      ids: Array.isArray(o.ids) ? o.ids.slice(0, 50).map((v) => str(v, 80)).filter(Boolean) : [],
      contacts: Object.fromEntries(Object.entries(contacts).slice(0, 20).map(([k, v]) => [str(k, 200), Array.isArray(v) ? v.slice(0, 20).map((x) => str(x, 80)) : []])) as Record<string, string[]>,
      resend: o.resend === true,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SendResult[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.ids.length) throw new MesError("מסמנים לפחות תעודה אחת");
      const s = await server();
      const origin = await siteOrigin();
      return withTransaction(async (sql) => {
        const docs = await sql<{ customer: string }>`select distinct customer from deliveries where id = any(${data.ids}::text[]) and plant_id = ${member.plantId} order by customer`;
        const out: SendResult[] = [];
        for (const d of docs) {
          const picked = data.contacts[d.customer];
          out.push(await s.sendForCustomer(sql, { plantId: member.plantId, customer: d.customer, contactIds: picked?.length ? picked : undefined, origin: "office", by: member.displayName, origin_url: origin, resend: data.resend }));
        }
        return out;
      });
    });
  });

/** מה שהחלון צריך לפני השליחה: לכל לקוח של התעודות שסומנו — הסימון, החותמים, ומה כבר נשלח בשעה האחרונה */
export type WaSendPlan = { customer: string; on: boolean; notes: string[]; signers: { id: string; name: string; phone: string; valid: boolean }[]; recent: string[] }[];
export const waSignSendPlan = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ids: Array.isArray(obj(input).ids) ? (obj(input).ids as unknown[]).slice(0, 50).map((v) => str(v, 80)).filter(Boolean) : [] }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ plantOn: boolean; dryRun: boolean; customers: WaSendPlan }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const s = await server();
      const { docLabel } = await import("@/lib/mes/rules/delivery-status");
      const { maskedPhone, phoneTail } = await import("@/lib/mes/rules/wa-sign");
      const docs = await sql<{ id: string; doc_no: string; customer: string }>`select id, doc_no, customer from deliveries where id = any(${data.ids}::text[]) and plant_id = ${member.plantId} order by customer, doc_no`;
      const customers: WaSendPlan = [];
      for (const name of [...new Set(docs.map((d) => d.customer))]) {
        const card = (await sql<{ notes_wa_sign: boolean }>`select notes_wa_sign from customers where plant_id = ${member.plantId} and name = ${name} limit 1`)[0];
        const signers = await s.signersOf(sql, member.plantId, name);
        const mine = docs.filter((d) => d.customer === name);
        const recent = await sql<{ id: string }>`
          select distinct (jsonb_array_elements_text(detail -> 'notes')) as id from wa_sign_events
          where plant_id = ${member.plantId} and action = 'send' and created_at > now() - interval '1 hour'
        `;
        customers.push({
          customer: name,
          on: Boolean(card?.notes_wa_sign),
          notes: mine.map((d) => docLabel(d.doc_no)),
          signers: signers.map((c) => ({ id: c.id, name: c.name, phone: maskedPhone(phoneTail(c.phone)), valid: Boolean(waMobile(c.phone)) })),
          recent: mine.filter((d) => recent.some((r) => r.id === d.id)).map((d) => docLabel(d.doc_no)),
        });
      }
      const st = await s.waSettingsOf(sql, member.plantId);
      return { plantOn: st.enabled, dryRun: st.dryRun, customers };
    });
  });

export const waSignRevoke = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { contactId: str(o.contactId, 80), customer: str(o.customer, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.contactId && !data.customer) throw new MesError("מה מבטלים?");
      const s = await server();
      return withTransaction((sql) =>
        s.revokeLinks(sql, member.plantId, data.contactId ? { contactId: data.contactId } : { customer: data.customer }, "בוטל במשרד", member.displayName),
      );
    });
  });

export const waSignNoteState = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<WaNoteState>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return (await server()).noteState(await getSql(), member.plantId, data.id);
    });
  });
