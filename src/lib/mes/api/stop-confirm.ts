/**
 * תיאום עם הלקוח (בעלים 10.11): קישור אישי לכל תחנה ביום, שנשלח בוואטסאפ או במייל מהמשרד, בלחיצה.
 * הלקוח מאשר הגעה, כתובת, איש קשר, טלפון ובין אילו שעות, או מבקש שינוי, או "לא ביום הזה". כל תשובה מסמנת את היום לחישוב חוזר.
 * בלי התחברות: הדף מציג רק את שם הלקוח, מה מגיע ומתי, בלי מחירים. במסד רק ה־hash, והקישור פג בסוף היום המתוכנן.
 */
import { createServerFn } from "@tanstack/react-start";
import { randomBytes } from "node:crypto";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { israelInstant, israelYmd } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { splitShipInfo } from "@/lib/mes/rules/delivery-pack";
import { readHours } from "@/lib/mes/rules/receiving-hours";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";
import { addressOneLine } from "@/lib/mes/rules/delivery-pack";

const TOKEN = /^[0-9a-f]{48}$/;

export type ConfirmDefaults = { label: string; customer: string; address: string; contact: string; phone: string; fromMinute: number | null; toMinute: number | null; mails: string[] };
export type ConfirmPublic = ConfirmDefaults & { day: string; around: string; answer: string; note: string };

const refOf = (input: unknown) => {
  const o = obj(input);
  const kind = str(o.kind, 10) === "order" ? "order" : "delivery";
  const day = str(o.day, 10);
  return { kind, id: str(o.id, 80), day: /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "" } as const;
};

/** מה כבר ידוע על התחנה: מההזמנה או מהתעודה, ואחרת מכרטיס הלקוח */
async function defaultsOf(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, kind: "order" | "delivery", id: string): Promise<ConfirmDefaults | null> {
  if (kind === "delivery") {
    const d = (await sql<{ doc_no: string; customer: string; ship_address: string; ship_contact: string; ship_phone: string; ship_info: string; docs_emails: string | null; contact: string | null; phone: string | null }>`
      select d.doc_no, d.customer, d.ship_address, coalesce(d.ship_contact, '') as ship_contact, coalesce(d.ship_phone, '') as ship_phone, d.ship_info,
             c.docs_emails, c.contact, c.phone
      from deliveries d left join customers c on c.plant_id = d.plant_id and c.name = d.customer
      where d.id = ${id} and d.plant_id = ${plantId} and d.status = 'issued'
    `)[0];
    if (!d) return null;
    const w = readHours(splitShipInfo(d.ship_info ?? "").hours);
    const first = w.ok ? w.windows[0] : undefined;
    return { label: `תעודה ${docLabel(d.doc_no)}`, customer: d.customer, address: addressOneLine(d.ship_address), contact: d.ship_contact || d.contact || "", phone: d.ship_phone || d.phone || "", fromMinute: first?.from ?? null, toMinute: first?.to ?? null, mails: (d.docs_emails ?? "").split(",").map((x) => x.trim()).filter(Boolean) };
  }
  const o = (await sql<{ job_no: string; customer: string; spec: string; address: string | null; city: string | null; contact: string | null; phone: string | null; docs_emails: string | null }>`
    select o.job_no, o.customer, o.spec, c.address, c.city, c.contact, c.phone, c.docs_emails
    from orders o left join customers c on c.plant_id = o.plant_id and c.name = o.customer
    where o.id = ${id} and o.plant_id = ${plantId}
  `)[0];
  if (!o) return null;
  let spec: Record<string, string> = {};
  try {
    spec = JSON.parse(o.spec || "{}") as Record<string, string>;
  } catch {
    spec = {};
  }
  const address = spec.shipAddress ? [spec.shipAddress, spec.shipToCity].filter(Boolean).join(", ") : [o.address, o.city].filter(Boolean).join(", ");
  const w = readHours(spec.shipHours ?? "");
  const first = w.ok ? w.windows[0] : undefined;
  return { label: `פקע ${o.job_no}`, customer: o.customer, address, contact: spec.shipToContact || o.contact || "", phone: spec.shipToPhone || o.phone || "", fromMinute: first?.from ?? null, toMinute: first?.to ?? null, mails: (o.docs_emails ?? "").split(",").map((x) => x.trim()).filter(Boolean) };
}

/** קישור חדש לתחנה ביום. קישור קודם לאותה תחנה ולאותו יום מבוטל, ותשובה שכבר ניתנה עוברת אליו */
export const createStopConfirm = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ...refOf(input), via: str(obj(input).via, 10) === "mail" ? "mail" : "whatsapp" }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ token: string; defaults: ConfirmDefaults }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!data.day || data.day < israelYmd()) throw new MesError("בוחרים יום שעוד לא עבר");
      const sql = await getSql();
      const defaults = await defaultsOf(sql, member.plantId, data.kind, data.id);
      if (!defaults) throw new MesError(data.kind === "order" ? "ההזמנה לא נמצאה" : "אפשר לתאם רק תעודה שהונפקה ועוד לא נחתמה");
      const token = randomBytes(24).toString("hex");
      const prev = (await sql<{ answer: string; answered_at: string | null; address: string; contact: string; phone: string; from_minute: number | null; to_minute: number | null; note: string }>`
        update stop_confirmations set revoked_at = now()
        where plant_id = ${member.plantId} and ref_kind = ${data.kind} and ref_id = ${data.id} and day = ${data.day}::date and revoked_at is null
        returning answer, answered_at::text as answered_at, address, contact, phone, from_minute, to_minute, note
      `)[0];
      await sql`
        insert into stop_confirmations (id, plant_id, ref_kind, ref_id, day, customer, label, token_hash, expires_at, sent_via, created_by_name,
                                        answer, answered_at, address, contact, phone, from_minute, to_minute, note)
        values (${crypto.randomUUID()}, ${member.plantId}, ${data.kind}, ${data.id}, ${data.day}::date, ${defaults.customer}, ${defaults.label}, ${await hashToken(token)},
                ${israelInstant(data.day, 24 * 60).toISOString()}::timestamptz, ${data.via}, ${member.displayName},
                ${prev?.answer ?? ""}, ${prev?.answered_at ?? null}::timestamptz, ${prev?.address ?? ""}, ${prev?.contact ?? ""}, ${prev?.phone ?? ""}, ${prev?.from_minute ?? null}, ${prev?.to_minute ?? null}, ${prev?.note ?? ""})
      `;
      return { token, defaults };
    });
  });

/** הדף של הלקוח. פג או בוטל: null */
export const stopConfirmView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 80) }))
  .handler(async ({ data }): Promise<Result<ConfirmPublic | null>> => {
    return settle(async () => {
      if (!TOKEN.test(data.token)) return null;
      const sql = await getSql();
      const c = (await sql<{ plant_id: string; ref_kind: "order" | "delivery"; ref_id: string; day: string; device_id: string | null; answer: string; address: string; contact: string; phone: string; from_minute: number | null; to_minute: number | null; note: string }>`
        select plant_id, ref_kind, ref_id, day::text as day, null::text as device_id, answer, address, contact, phone, from_minute, to_minute, note
        from stop_confirmations where token_hash = ${await hashToken(data.token)} and revoked_at is null and expires_at > now()
      `)[0];
      if (!c) return null;
      const defaults = await defaultsOf(sql, c.plant_id, c.ref_kind, c.ref_id);
      if (!defaults) return null;
      // שעת הגעה משוערת מהסידור של היום, אם כבר חושב
      const noteKey = c.ref_kind === "order" ? `order:${c.ref_id}` : c.ref_id;
      const plan = (await sql<{ eta: string | null }>`
        select s->>'eta' as eta from truck_day_plans p, jsonb_array_elements(p.stops) s
        where p.plant_id = ${c.plant_id} and p.day = ${c.day}::date and s->'noteIds' ? ${noteKey} limit 1
      `)[0];
      const around = plan?.eta ? new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(plan.eta)) : "";
      return {
        ...defaults,
        mails: [],
        address: c.address || defaults.address,
        contact: c.contact || defaults.contact,
        phone: c.phone || defaults.phone,
        fromMinute: c.from_minute ?? defaults.fromMinute,
        toMinute: c.to_minute ?? defaults.toMinute,
        day: c.day,
        around,
        answer: c.answer,
        note: c.note,
      };
    });
  });

export const answerStopConfirm = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const minute = (v: unknown) => {
      const n = Math.trunc(Number(v));
      return v === null || v === undefined || v === "" || !Number.isFinite(n) || n < 0 || n > 1440 ? null : n;
    };
    const answer = str(o.answer, 10);
    return {
      token: str(o.token, 80),
      answer: (["confirm", "change", "decline"].includes(answer) ? answer : "") as "confirm" | "change" | "decline" | "",
      address: str(o.address, 200),
      contact: str(o.contact, 80),
      phone: str(o.phone, 40),
      fromMinute: minute(o.fromMinute),
      toMinute: minute(o.toMinute),
      note: str(o.note, 300),
    };
  })
  .handler(async ({ data }): Promise<Result<boolean>> => {
    return settle(async () => {
      if (!TOKEN.test(data.token) || !data.answer) throw new MesError("בוחרים תשובה");
      if (data.answer !== "decline" && (data.fromMinute === null || data.toMinute === null || data.fromMinute >= data.toMinute)) throw new MesError("שעת הסיום צריכה להיות אחרי שעת ההתחלה");
      const sql = await getSql();
      const c = (await sql<{ plant_id: string; ref_kind: string; ref_id: string; day: string; label: string; customer: string }>`
        update stop_confirmations set answer = ${data.answer}, answered_at = now(), address = ${data.address}, contact = ${data.contact}, phone = ${data.phone},
               from_minute = ${data.fromMinute}, to_minute = ${data.toMinute}, note = ${data.note}
        where token_hash = ${await hashToken(data.token)} and revoked_at is null and expires_at > now()
        returning plant_id, ref_kind, ref_id, day::text as day, label, customer
      `)[0];
      if (!c) throw new MesError("הקישור כבר לא פעיל");
      // התשובה משנה את הנתונים של היום: הסידור צריך חישוב חוזר לפני אישור
      const noteKey = c.ref_kind === "order" ? `order:${c.ref_id}` : c.ref_id;
      await sql`
        update truck_day_plans set stale = true, status = 'draft', approved_at = null, approved_by_name = ''
        where plant_id = ${c.plant_id} and day = ${c.day}::date and exists (select 1 from jsonb_array_elements(stops) s where s->'noteIds' ? ${noteKey})
      `;
      if (data.answer !== "confirm") {
        const day = israelYmd();
        await sql`
          insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
          values (${crypto.randomUUID()}, ${c.plant_id}, ${`${data.answer === "decline" ? "לקוח ביקש לא להגיע" : "לקוח ביקש שינוי באספקה"}: ${c.label} · ${c.customer}`},
                  ${`ליום ${c.day}. ${data.note || ""}`.trim()}, 'todo', 'high', 'admin', ${day}::date, ${day}::date)
        `;
      }
      return true;
    });
  });

export type StopConfirmState = { kind: string; id: string; answer: string; answeredAt: string; sentVia: string; note: string; contact: string; phone: string; fromMinute: number | null; toMinute: number | null; address: string };

/** מצב התיאום של כל התחנות ביום, למסכי התכנון */
export async function confirmationsOfDay(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, day: string): Promise<StopConfirmState[]> {
  const rows = await sql<{ ref_kind: string; ref_id: string; answer: string; answered_at: string | null; sent_via: string; note: string; contact: string; phone: string; from_minute: number | null; to_minute: number | null; address: string }>`
    select ref_kind, ref_id, answer, answered_at::text as answered_at, sent_via, note, contact, phone, from_minute, to_minute, address
    from stop_confirmations where plant_id = ${plantId} and day = ${day}::date and revoked_at is null
  `;
  return rows.map((r) => ({ kind: r.ref_kind, id: r.ref_id, answer: r.answer, answeredAt: r.answered_at ?? "", sentVia: r.sent_via, note: r.note, contact: r.contact, phone: r.phone, fromMinute: r.from_minute, toMinute: r.to_minute, address: r.address }));
}
