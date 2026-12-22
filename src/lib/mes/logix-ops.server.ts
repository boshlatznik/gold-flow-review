/**
 * LOGIX שלב 2 (audit/LOGIX-plan-for-GPT.md: "מודל הנתונים", שלב 2, החלטת בעלים 9, צעד ה): תאריך מבוקש ומובטח, תור הצעות, פיד חריגים
 * וקיבולת משאית ליום. הכל מאחורי המודול logix_ops (כבוי כברירת מחדל: אין שורה ב־plant_modules).
 *
 * הכללים:
 * - הסוכן מבקש תאריך; הבוט (או סוכן) רושם אותו כהצעה; רק אדם מאשר אותו כמובטח. decideProposalCore ו־setPromisedCore דוחים בוט
 *   (isBot) — קבוע בקוד, לא מתג ולא הרשאת מפתח. אין לבוט נקודה שמאשרת או קובעת מובטח.
 * - החריגים נוצרים במעבר קריאה על הנתונים הקיימים (תעודות, שיבוצים, פקעות): כותבים רק ל־logix_exceptions, לא משנים שום דבר אחר.
 * - קיבולת היא אזהרה בלבד: שום פעולה לא נחסמת בגללה (חסימות — שלב 4, במתג).
 * - כל שינוי נרשם ביומן המשלוחים עם ערך קודם / חדש (0288).
 */
import { withTransaction, type Sql } from "@/lib/db";
import { isBot, logUserAction, type DeliveryActor } from "@/lib/mes/delivery-actions.server";
import { MesError } from "@/lib/mes/api/core";
import { addDaysYmd, israelYmd } from "@/lib/mes/rules/dates";
import { deliveredLinesSql } from "@/lib/mes/rules/logix-delivered";
import { weekAssignmentConflicts } from "@/lib/mes/week-assignment-conflicts.server";

import { LOGIX_MODULE, ackInput, dateOrNull, decideInput, partOf, promisedInput, proposeInput, requestedInput } from "@/lib/mes/logix-ops-input";
// the inputs live in logix-ops-input.ts (no .server), so api/*.ts can import them at the top
export { LOGIX_MODULE, ackInput, decideInput, promisedInput, proposeInput, requestedInput } from "@/lib/mes/logix-ops-input";

/** המודול דולק במפעל (לבוט, שאין לו פרופיל) */
export async function logixOn(sql: Sql, plantId: string): Promise<boolean> {
  const r = await sql<{ on: boolean }>`select exists (select 1 from plant_modules where plant_id = ${plantId} and module_id = ${LOGIX_MODULE} and enabled) as on`;
  return Boolean(r[0]?.on);
}

/** מסך: המודול דולק (Profile.modules) */
export function requireLogix(member: { modules?: readonly string[] }) {
  if (!member.modules?.includes(LOGIX_MODULE)) throw new MesError("המודול LOGIX לא פעיל במפעל (ניהול ← מודולים)");
}

export const promiseSubject = (orderId: string, part: number) => `order:${orderId}:${part}`;

type PromisedRow = { requested: string | null; proposed: string | null; promised: string | null; status: string; source: string; set_by_name: string };
async function promisedRow(sql: Sql, plantId: string, orderId: string, part: number): Promise<PromisedRow | null> {
  return (
    (
      await sql<PromisedRow>`
        select requested::text as requested, proposed::text as proposed, promised::text as promised, status, source, set_by_name
        from promised_dates where plant_id = ${plantId} and order_id = ${orderId} and part = ${part} for update
      `
    )[0] ?? null
  );
}
async function lockOrder(sql: Sql, plantId: string, orderId: string) {
  const o = (await sql<{ id: string; job_no: string }>`select id, job_no from orders where id = ${orderId} and plant_id = ${plantId} for update`)[0];
  if (!o) throw new MesError("ההזמנה לא נמצאה");
  return o;
}

// ───────────── תאריך מבוקש ─────────────


/** תאריך מבוקש (מה שהלקוח / הסוכן ביקשו). אדם מהמסך */
export async function setRequestedCore(actor: DeliveryActor, data: ReturnType<typeof requestedInput>): Promise<boolean> {
  if (isBot(actor)) throw new MesError("הבוט רושם בקשה רק כהצעה (propose)");
  return withTransaction(async (sql) => {
    await lockOrder(sql, actor.plantId, data.orderId);
    const before = await promisedRow(sql, actor.plantId, data.orderId, data.part);
    await sql`
      insert into promised_dates (plant_id, order_id, part, requested, set_by, set_by_name, set_at, source, status)
      values (${actor.plantId}, ${data.orderId}, ${data.part}, ${data.date}::date, ${actor.userId}, ${actor.displayName}, now(), 'office', 'proposed')
      on conflict (plant_id, order_id, part) do update set requested = excluded.requested
    `;
    await logUserAction(sql, actor, "setRequestedDate", data, [data.orderId], { strict: true, before: before ? { requested: before.requested } : null, after: { requested: data.date } });
    return true;
  });
}

// ───────────── הצעות ─────────────


/**
 * הצעה לאישור אדם. promise: תאריך מובטח להזמנה ולחלק (הבוט רושם את מה שהסוכן ביקש). note: המלצה חופשית על נושא.
 * הצעה פתוחה אחת לכל נושא: הצעה חדשה מחליפה את הפתוחה. לא משנה את התאריך המובטח — רק אדם, ב־decideProposalCore.
 */
export async function proposeCore(actor: DeliveryActor, data: ReturnType<typeof proposeInput>): Promise<{ id: string }> {
  const bot = isBot(actor);
  const source = bot ? "bot" : (data.source ?? "office");
  return withTransaction(async (sql) => {
    let subject: string;
    let payload: Record<string, unknown>;
    if (data.kind === "promise") {
      if (!data.orderId) throw new MesError("חסרה הזמנה (orderId)");
      if (!data.date) throw new MesError("חסר תאריך להצעה");
      if (data.date < israelYmd()) throw new MesError("אי אפשר להציע תאריך שעבר");
      const order = await lockOrder(sql, actor.plantId, data.orderId);
      subject = promiseSubject(data.orderId, data.part);
      payload = { orderId: data.orderId, part: data.part, jobNo: order.job_no, date: data.date, requested: data.requested, source, text: data.text };
    } else {
      if (!data.subject || !data.text) throw new MesError("להמלצה צריך נושא וטקסט");
      subject = data.subject;
      payload = { text: data.text, source };
    }
    const id = crypto.randomUUID();
    const row = (
      await sql<{ id: string }>`
        insert into logix_proposals (id, plant_id, kind, subject, payload, proposed_by, proposed_by_name, proposed_kind)
        values (${id}, ${actor.plantId}, ${data.kind}, ${subject}, ${JSON.stringify(payload)}::jsonb, ${actor.userId}, ${actor.displayName}, ${bot ? "bot" : "user"})
        on conflict (plant_id, kind, subject) where decided_at is null
        do update set payload = excluded.payload, proposed_by = excluded.proposed_by, proposed_by_name = excluded.proposed_by_name, proposed_kind = excluded.proposed_kind, created_at = now()
        returning id
      `
    )[0]!;
    if (data.kind === "promise") {
      const before = await promisedRow(sql, actor.plantId, data.orderId, data.part);
      // רק "מוצע" ומבוקש ריק. מובטח שכבר נקבע נשאר מובטח עד שאדם מחליט
      await sql`
        insert into promised_dates (plant_id, order_id, part, requested, proposed, set_by, set_by_name, set_at, source, status)
        values (${actor.plantId}, ${data.orderId}, ${data.part}, ${data.requested ?? data.date}::date, ${data.date}::date, ${actor.userId}, ${actor.displayName}, now(), ${source}, 'proposed')
        on conflict (plant_id, order_id, part) do update set
          proposed = excluded.proposed,
          requested = coalesce(promised_dates.requested, excluded.requested),
          status = case when promised_dates.status = 'promised' then 'promised' else 'proposed' end
      `;
      await logUserAction(sql, actor, "proposePromise", data, [row.id, data.orderId], { strict: true, before: before ? { proposed: before.proposed } : null, after: { proposed: data.date } });
    } else {
      await logUserAction(sql, actor, "proposeNote", data, [row.id], { strict: true });
    }
    return { id: row.id };
  });
}


/** רק אדם מחליט. בוט (או קוד שמתחזה לבוט) נדחה תמיד — בלי קשר למפתח או ל־scope */
export async function decideProposalCore(actor: DeliveryActor, data: ReturnType<typeof decideInput>): Promise<{ decision: "approved" | "rejected" }> {
  if (isBot(actor)) throw new MesError("רק אדם מחליט על הצעה. הבוט יכול רק להציע");
  if (!actor.userId) throw new MesError("חסר מי מחליט");
  return withTransaction(async (sql) => {
    const p = (
      await sql<{ id: string; kind: string; subject: string; payload: Record<string, unknown> }>`
        select id, kind, subject, payload from logix_proposals where id = ${data.id} and plant_id = ${actor.plantId} and decided_at is null for update
      `
    )[0];
    if (!p) throw new MesError("ההצעה כבר הוחלטה או לא נמצאה");
    const decision = data.approve ? "approved" : "rejected";
    let before: unknown = null;
    let after: unknown = null;
    if (p.kind === "promise") {
      const orderId = String(p.payload.orderId ?? "");
      const part = partOf(p.payload.part);
      const date = dateOrNull(p.payload.date, "תאריך");
      await lockOrder(sql, actor.plantId, orderId);
      const row = await promisedRow(sql, actor.plantId, orderId, part);
      before = row ? { promised: row.promised, status: row.status } : null;
      if (data.approve) {
        if (!date) throw new MesError("בהצעה אין תאריך");
        // כמו setPromisedCore: שינוי של מובטח קיים רק עם סיבה
        if (row?.status === "promised" && row.promised && row.promised !== date && !data.reason.trim()) throw new MesError("שינוי של תאריך מובטח צריך סיבה");
        const source = p.payload.source === "agent" || p.payload.source === "bot" ? String(p.payload.source) : "office";
        await sql`
          insert into promised_dates (plant_id, order_id, part, promised, set_by, set_by_name, set_at, source, status)
          values (${actor.plantId}, ${orderId}, ${part}, ${date}::date, ${actor.userId}, ${actor.displayName}, now(), ${source}, 'promised')
          on conflict (plant_id, order_id, part) do update set promised = excluded.promised, proposed = null, set_by = excluded.set_by,
            set_by_name = excluded.set_by_name, set_at = now(), source = excluded.source, status = 'promised'
        `;
        after = { promised: date, status: "promised" };
      } else if (row) {
        const status = row.status === "promised" ? "promised" : "rejected";
        await sql`update promised_dates set proposed = null, status = ${status} where plant_id = ${actor.plantId} and order_id = ${orderId} and part = ${part}`;
        after = { promised: row.promised, status };
      }
    }
    await sql`
      update logix_proposals set decided_at = now(), decided_by = ${actor.userId}, decided_by_name = ${actor.displayName}, decision = ${decision}, reason = ${data.reason}
      where id = ${p.id}
    `;
    await logUserAction(sql, actor, "decideProposal", data, [p.id], { strict: true, before, after, reason: data.reason || undefined });
    return { decision };
  });
}


/** אדם קובע תאריך מובטח ישירות (משרד). שינוי של מובטח קיים — רק עם סיבה. בוט נדחה תמיד */
export async function setPromisedCore(actor: DeliveryActor, data: ReturnType<typeof promisedInput>): Promise<boolean> {
  if (isBot(actor)) throw new MesError("רק אדם קובע תאריך מובטח. הבוט יכול רק להציע");
  if (!data.date) throw new MesError("בוחרים תאריך מובטח");
  return withTransaction(async (sql) => {
    await lockOrder(sql, actor.plantId, data.orderId);
    const before = await promisedRow(sql, actor.plantId, data.orderId, data.part);
    if (before?.status === "promised" && before.promised && before.promised !== data.date && !data.reason) throw new MesError("שינוי של תאריך מובטח צריך סיבה");
    await sql`
      insert into promised_dates (plant_id, order_id, part, promised, set_by, set_by_name, set_at, source, status)
      values (${actor.plantId}, ${data.orderId}, ${data.part}, ${data.date}::date, ${actor.userId}, ${actor.displayName}, now(), 'office', 'promised')
      on conflict (plant_id, order_id, part) do update set promised = excluded.promised, proposed = null, set_by = excluded.set_by,
        set_by_name = excluded.set_by_name, set_at = now(), source = 'office', status = 'promised'
    `;
    // הצעה פתוחה על אותו נושא נסגרת: אותו תאריך = אושרה, אחר = נדחתה (הוחלף)
    await sql`
      update logix_proposals set decided_at = now(), decided_by = ${actor.userId}, decided_by_name = ${actor.displayName},
        decision = case when payload->>'date' = ${data.date} then 'approved' else 'rejected' end,
        reason = case when payload->>'date' = ${data.date} then '' else 'הוחלף בתאריך שנקבע במשרד' end
      where plant_id = ${actor.plantId} and kind = 'promise' and subject = ${promiseSubject(data.orderId, data.part)} and decided_at is null
    `;
    await logUserAction(sql, actor, "setPromisedDate", data, [data.orderId], {
      strict: true,
      before: before ? { promised: before.promised, status: before.status } : null,
      after: { promised: data.date, status: "promised" },
      reason: data.reason || undefined,
    });
    return true;
  });
}

export type LogixProposal = {
  id: string;
  kind: string;
  subject: string;
  date: string;
  requested: string;
  text: string;
  jobNo: string;
  customer: string;
  source: string;
  proposedBy: string;
  proposedKind: string;
  createdAt: string;
  decidedAt: string;
  decidedBy: string;
  decision: string;
  reason: string;
  currentPromised: string;
};

export async function listProposals(sql: Sql, plantId: string, open: boolean): Promise<LogixProposal[]> {
  const rows = await sql<{
    id: string; kind: string; subject: string; payload: Record<string, unknown>; proposed_by_name: string; proposed_kind: string; created_at: string;
    decided_at: string | null; decided_by_name: string; decision: string | null; reason: string; customer: string | null; job_no: string | null; promised: string | null;
  }>`
    select p.id, p.kind, p.subject, p.payload, p.proposed_by_name, p.proposed_kind, p.created_at::text as created_at, p.decided_at::text as decided_at,
           p.decided_by_name, p.decision, p.reason, o.customer, o.job_no, d.promised::text as promised
    from logix_proposals p
    left join orders o on o.id = p.payload->>'orderId' and o.plant_id = p.plant_id
    left join promised_dates d on d.plant_id = p.plant_id and d.order_id = p.payload->>'orderId' and d.part = coalesce((p.payload->>'part')::int, 1) and d.status = 'promised'
    where p.plant_id = ${plantId} and ((${open} and p.decided_at is null) or (not ${open} and p.decided_at is not null))
    order by coalesce(p.decided_at, p.created_at) desc
    limit 100
  `;
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    subject: r.subject,
    date: String(r.payload.date ?? ""),
    requested: String(r.payload.requested ?? ""),
    text: String(r.payload.text ?? ""),
    jobNo: r.job_no ?? String(r.payload.jobNo ?? ""),
    customer: r.customer ?? "",
    source: String(r.payload.source ?? ""),
    proposedBy: r.proposed_by_name,
    proposedKind: r.proposed_kind,
    createdAt: r.created_at,
    decidedAt: r.decided_at ?? "",
    decidedBy: r.decided_by_name,
    decision: r.decision ?? "",
    reason: r.reason,
    currentPromised: r.promised ?? "",
  }));
}

/** תאריכים לכל הזמנה (חלק 1 בתכנון השבוע) + ההצעה הפתוחה */
export type PromiseInfo = { requested: string; promised: string; status: string; source: string; setBy: string; proposalId: string; proposedDate: string; proposedBy: string };
export async function promisesFor(sql: Sql, plantId: string, orderIds: string[]): Promise<Map<string, PromiseInfo>> {
  if (!orderIds.length) return new Map();
  const [rows, open] = await Promise.all([
    sql<{ order_id: string; requested: string | null; promised: string | null; status: string; source: string; set_by_name: string }>`
      select order_id, requested::text as requested, promised::text as promised, status, source, set_by_name from promised_dates
      where plant_id = ${plantId} and part = 1 and order_id = any(${orderIds}::text[])
    `,
    sql<{ id: string; order_id: string; date: string; proposed_by_name: string }>`
      select id, payload->>'orderId' as order_id, payload->>'date' as date, proposed_by_name from logix_proposals
      where plant_id = ${plantId} and kind = 'promise' and decided_at is null and payload->>'orderId' = any(${orderIds}::text[]) and coalesce((payload->>'part')::int, 1) = 1
    `,
  ]);
  const out = new Map<string, PromiseInfo>();
  for (const id of orderIds) {
    const r = rows.find((x) => x.order_id === id);
    const p = open.find((x) => x.order_id === id);
    if (!r && !p) continue;
    out.set(id, {
      requested: r?.requested ?? "",
      promised: r?.status === "promised" ? (r.promised ?? "") : "",
      status: r?.status ?? "proposed",
      source: r?.source ?? "",
      setBy: r?.set_by_name ?? "",
      proposalId: p?.id ?? "",
      proposedDate: p?.date ?? "",
      proposedBy: p?.proposed_by_name ?? "",
    });
  }
  return out;
}

// ───────────── קיבולת ליום ולמשאית (אזהרה בלבד) ─────────────

export type TruckLoad = { day: string; deviceId: string; truck: string; pallets: number; capacity: number; base: number; trailerPallets: number; trailer: boolean; over: boolean; withTrailerFits: boolean };
export type PlannedReadiness = { orderId: string; part: number; day: string; deviceId: string; jobNo: string; customer: string; ready: number };

/** משטחים ליום ולמשאית: תעודות משובצות שלא נמסרו + פקעות משובצות מראש (המשטחים שנבחרו לחלק, אחרת מה שבממתין למשלוח) */
export async function truckLoads(sql: Sql, plantId: string, from: string, to: string): Promise<{ loads: TruckLoad[]; planned: PlannedReadiness[] }> {
  const [devices, notes, planned, plans] = await Promise.all([
(await import("@/lib/mes/route-devices.server")).routeDevices(sql, plantId, { carriers: false }),
    sql<{ day: string; device_id: string; pallets: number }>`
      select a.day::text as day, a.device_id,
             sum(greatest(coalesce(d.pallets, 0), (select coalesce(sum(l.pallets), 0) from delivery_lines l where l.delivery_id = d.id), (select count(*) from delivery_pallets p where p.delivery_id = d.id)))::int as pallets
      from truck_assignments a join deliveries d on d.id = a.delivery_id
      where a.plant_id = ${plantId} and a.day between ${from}::date and ${to}::date and d.status = 'issued' and d.pod_name = ''
      group by a.day, a.device_id
    `,
    sql<{ day: string; device_id: string; order_id: string; part: number; job_no: string; customer: string; ready: number }>`
      select p.day::text as day, p.device_id, p.order_id, p.part, o.job_no, o.customer,
             (case when p.plan_pallets is not null then p.plan_pallets
                   when p.plan_qty is not null then coalesce(greatest(1, ceil(p.plan_qty::numeric / nullif((
                     select avg(w.qty) from work_orders w
                     where w.order_id = p.order_id and w.qty > 0 and coalesce(w.sheet_ups, 0) = 0
                       and (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) = 'ship'
                   ), 0))), 1)
                   when jsonb_array_length(p.wo_ids) > 0 then jsonb_array_length(p.wo_ids) else (
               select count(*) from work_orders w
               where w.order_id = p.order_id and w.qty > 0 and coalesce(w.sheet_ups, 0) = 0
                 and (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) = 'ship'
                 and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
                 and not exists (select 1 from truck_planned_jobs o2 where o2.order_id = p.order_id and o2.part <> p.part and o2.wo_ids ? w.id)
             ) end)::int as ready
      from truck_planned_jobs p join orders o on o.id = p.order_id
      where p.plant_id = ${plantId} and p.day between ${from}::date and ${to}::date and p.device_id is not null
    `,
    sql<{ day: string; device_id: string; trailer: boolean }>`
      select day::text as day, device_id, trailer from truck_day_plans where plant_id = ${plantId} and day between ${from}::date and ${to}::date
    `,
  ]);
  const loads: TruckLoad[] = [];
  const keys = new Set([...notes.map((n) => `${n.day}|${n.device_id}`), ...planned.map((p) => `${p.day}|${p.device_id}`)]);
  for (const key of keys) {
    const [day, deviceId] = key.split("|") as [string, string];
    const dev = devices.find((d) => d.id === deviceId);
    if (!dev) continue;
    const pallets = Number(notes.find((n) => n.day === day && n.device_id === deviceId)?.pallets ?? 0) + planned.filter((p) => p.day === day && p.device_id === deviceId).reduce((a, p) => a + Number(p.ready), 0);
    const trailer = Boolean(plans.find((p) => p.day === day && p.device_id === deviceId)?.trailer);
    const base = Number(dev.capacity_pallets);
    const trailerPallets = Number(dev.trailer_pallets);
    const capacity = base + (trailer ? trailerPallets : 0);
    loads.push({ day, deviceId, truck: dev.name, pallets, capacity, base, trailerPallets, trailer, over: pallets > capacity, withTrailerFits: !trailer && trailerPallets > 0 && pallets <= base + trailerPallets });
  }
  return {
    loads,
    planned: planned.map((p) => ({ orderId: p.order_id, part: Number(p.part), day: p.day, deviceId: p.device_id, jobNo: p.job_no, customer: p.customer, ready: Number(p.ready) })),
  };
}

// ───────────── חריגים ─────────────

/** פרטי חריג: ערכים פשוטים (וגם רשימת השיבוצים של תעודה ביותר מיום אחד) — עוברים לדפדפן כמו שהם */
export type ExceptionDetails = { [k: string]: string | number | boolean | null | { day: string; deviceId: string; truck: string }[] };
export type FoundException = { kind: string; subject: string; severity: "info" | "warn" | "high"; details: ExceptionDetails };
export const EXCEPTION_KINDS = ["promise_passed", "planned_not_ready", "note_two_days", "truck_over_capacity"] as const;

/** מעבר קריאה בלבד על הנתונים הקיימים: מה חריג עכשיו. לא כותב (scanExceptions שומר את התוצאה בפיד) */
export async function findExceptions(sql: Sql, plantId: string, today = israelYmd()): Promise<FoundException[]> {
  const ahead = addDaysYmd(today, 7);
  const [passed, conflicts, { loads, planned }] = await Promise.all([
    // נמסר = ההגדרה המשותפת עם OTIF (rules/logix-delivered): תעודה שנחתמה (shipped) ונמסרה בה כמות להזמנה סוגרת את החריג
    sql.query(
      `select p.order_id, p.part, p.promised::text as promised, o.job_no, o.customer
       from promised_dates p join orders o on o.id = p.order_id
       where p.plant_id = $1 and p.status = 'promised' and p.promised < $2::date
         and not exists (select 1 from (${deliveredLinesSql("$1")}) dl where dl.order_id = p.order_id and dl.qty > 0)`,
      [plantId, today],
    ) as Promise<{ order_id: string; part: number; promised: string; job_no: string; customer: string }[]>,
    weekAssignmentConflicts(sql, plantId, addDaysYmd(today, -7), addDaysYmd(today, 14)),
    truckLoads(sql, plantId, today, ahead),
  ]);
  const out: FoundException[] = [];
  for (const p of passed)
    out.push({ kind: "promise_passed", subject: promiseSubject(p.order_id, Number(p.part)), severity: "high", details: { orderId: p.order_id, part: Number(p.part), jobNo: p.job_no, customer: p.customer, promised: p.promised } });
  for (const p of planned)
    if (p.ready === 0)
      out.push({
        kind: "planned_not_ready",
        subject: `plan:${p.orderId}:${p.part}:${p.day}`,
        severity: p.day <= addDaysYmd(today, 1) ? "high" : "warn",
        details: { orderId: p.orderId, part: p.part, jobNo: p.jobNo, customer: p.customer, day: p.day, deviceId: p.deviceId },
      });
  for (const c of conflicts)
    out.push({ kind: "note_two_days", subject: `note:${c.deliveryId}`, severity: "high", details: { deliveryId: c.deliveryId, document: c.document, customer: c.customer, assignments: c.assignments } });
  for (const l of loads)
    if (l.over)
      out.push({
        kind: "truck_over_capacity",
        subject: `truck:${l.deviceId}:${l.day}`,
        severity: "warn",
        details: { day: l.day, deviceId: l.deviceId, truck: l.truck, pallets: l.pallets, capacity: l.capacity, withTrailerFits: l.withTrailerFits },
      });
  return out;
}

/** שומר את מה שנמצא בפיד: חדש נפתח, קיים מתעדכן, מה שכבר לא חריג נסגר (resolved). חריג שחזר אחרי שנסגר — פתוח מחדש, בלי ack */
export async function scanExceptions(sql: Sql, plantId: string, today = israelYmd()): Promise<number> {
  const found = await findExceptions(sql, plantId, today);
  for (const f of found) {
    await sql`
      insert into logix_exceptions (id, plant_id, kind, subject, severity, details)
      values (${crypto.randomUUID()}, ${plantId}, ${f.kind}, ${f.subject}, ${f.severity}, ${JSON.stringify(f.details)}::jsonb)
      on conflict (plant_id, kind, subject) do update set
        severity = excluded.severity, details = excluded.details, seen_at = now(),
        created_at = case when logix_exceptions.resolved_at is null then logix_exceptions.created_at else now() end,
        ack_at = case when logix_exceptions.resolved_at is null then logix_exceptions.ack_at else null end,
        ack_by = case when logix_exceptions.resolved_at is null then logix_exceptions.ack_by else null end,
        ack_by_name = case when logix_exceptions.resolved_at is null then logix_exceptions.ack_by_name else '' end,
        resolved_at = null
    `;
  }
  const keys = found.map((f) => `${f.kind}|${f.subject}`);
  await sql`
    update logix_exceptions set resolved_at = now()
    where plant_id = ${plantId} and resolved_at is null and kind = any(${[...EXCEPTION_KINDS]}::text[]) and not ((kind || '|' || subject) = any(${keys}::text[]))
  `;
  return found.length;
}

export type LogixException = { id: string; kind: string; subject: string; severity: string; details: ExceptionDetails; createdAt: string; ackAt: string; ackBy: string };

export async function listExceptions(sql: Sql, plantId: string, includeAcked: boolean): Promise<LogixException[]> {
  const rows = await sql<{ id: string; kind: string; subject: string; severity: string; details: ExceptionDetails; created_at: string; ack_at: string | null; ack_by_name: string }>`
    select id, kind, subject, severity, details, created_at::text as created_at, ack_at::text as ack_at, ack_by_name from logix_exceptions
    where plant_id = ${plantId} and resolved_at is null and (${includeAcked} or ack_at is null)
    order by (ack_at is null) desc, case severity when 'high' then 0 when 'warn' then 1 else 2 end, created_at desc
    limit 200
  `;
  return rows.map((r) => ({ id: r.id, kind: r.kind, subject: r.subject, severity: r.severity, details: r.details ?? {}, createdAt: r.created_at, ackAt: r.ack_at ?? "", ackBy: r.ack_by_name }));
}


/** "ראיתי" — גם הבוט מותר (scope exceptions). לא משנה שום נתון חוץ מהפיד */
export async function ackExceptionCore(actor: DeliveryActor, data: ReturnType<typeof ackInput>): Promise<boolean> {
  return withTransaction(async (sql) => {
    const r = await sql`
      update logix_exceptions set ack_at = now(), ack_by = ${actor.userId}, ack_by_name = ${actor.displayName}
      where id = ${data.id} and plant_id = ${actor.plantId} and ack_at is null returning id
    `;
    if (!r.length) throw new MesError("החריג כבר סומן או לא נמצא");
    await logUserAction(sql, actor, "ackException", data, [data.id], { strict: true });
    return true;
  });
}
