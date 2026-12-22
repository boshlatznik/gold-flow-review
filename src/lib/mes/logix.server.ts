/**
 * LOGIX שלבים 4–5 בשרת (תוכנית audit/LOGIX-plan-for-GPT.md, צעד ח: "אזהרה שבוע קודם, חסימה אחרי אישור"):
 * - מצב נסיעה לכל סידור (rules/logix-trip.ts), מהנתונים הקיימים: status, received_at (0295), הנקודות והחתימות.
 * - שינוי של המשרד בסידור שהנהג כבר קיבל: נרשם ביומן עם הסיבה. מתג logix_blocks כבוי = אזהרה; דולק = בלי סיבה נחסם, ובוט נחסם תמיד.
 * - בדיקות אישור: קיבולת (+נגרר), תעודה שמשובצת גם ביום אחר, רכב לא פעיל. אותו מתג.
 * - הודעה לסוכן כשהיום או המשאית של הזמנה השתנו (מתג logix_agent_notify, כבוי כברירת מחדל).
 * - OTIF ללקוח / שבוע / חודש, קריאה בלבד.
 * המתגים בטבלת plant_modules (src/modules/registry.ts), הבעלים מדליק בניהול ← מודולים. ההחלטה בשרת, לפי המפעל: הבוט לא עוקף אותה.
 * הנהג ("חשב מחדש" בטלפון) לא עובר כאן: הבעלים 19.11, הסידור נשאר מאושר כרגע.
 */
import type { Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { isBot, logUserAction, type DeliveryActor } from "@/lib/mes/delivery-actions.server";
import { fmtDate, israelYmd } from "@/lib/mes/rules/dates";
import { deliveredLinesSql } from "@/lib/mes/rules/logix-delivered";
import { BOT_LOCKED, lockedState, otifLine, REASON_NEEDED, tripState, TRIP_LABEL, type OtifLine, type OtifOrder, type TripState } from "@/lib/mes/rules/logix-trip";
import type { PlanStop } from "@/lib/mes/rules/route-plan";
import type { ModuleId } from "@/modules/registry";

/** מתג של המפעל. בלי שורה = כבוי */
export async function logixSwitch(sql: Sql, plantId: string, id: Extract<ModuleId, "logix_blocks" | "logix_agent_notify">): Promise<boolean> {
  return (await sql`select 1 from plant_modules where plant_id = ${plantId} and module_id = ${id} and enabled`).length > 0;
}

export type TripPlanRow = { device_id: string; day: string; status: string; stops: PlanStop[]; received_at: string | null };
export type TripInfo = { state: TripState; label: string; receivedAt: string; departedAt: string };

const key = (day: string, deviceId: string) => `${day}|${deviceId}`;

/** מצב הנסיעה לכל סידור. מפתח: "יום|רכב". קריאה אחת לחתימות, ואחת לנקודות רק של סידורים שהנהג קיבל */
export async function tripStates(sql: Sql, plantId: string, plans: TripPlanRow[]): Promise<Map<string, TripInfo>> {
  const approved = plans.filter((p) => p.status === "approved" && (p.stops ?? []).length > 0);
  const noteIds = [...new Set(approved.flatMap((p) => p.stops.flatMap((s) => s.noteIds)).filter((id) => !/^(order|ext|task):/.test(id)))];
  const shipped = new Set(
    noteIds.length ? (await sql<{ id: string }>`select id from deliveries where plant_id = ${plantId} and status = 'shipped' and id = any(${noteIds}::text[])`).map((r) => r.id) : [],
  );
  const received = approved.filter((p) => p.received_at);
  const departed = new Map<string, string>();
  if (received.length) {
    const [{ truckSettings }, { departedAt }] = await Promise.all([import("@/lib/mes/truck-plan.server"), import("@/lib/mes/deliveries.server")]);
    const s = await truckSettings(sql, plantId);
    const depot = s.depotLat !== null && s.depotLng !== null ? { lat: s.depotLat, lng: s.depotLng } : null;
    const points = depot
      ? await sql<{ device_id: string; day: string; at: string; lat: number; lng: number }>`
          select device_id, (at at time zone 'Asia/Jerusalem')::date::text as day, at::text as at, lat, lng from truck_points
          where plant_id = ${plantId} and device_id = any(${[...new Set(received.map((p) => p.device_id))]}::text[])
            and (at at time zone 'Asia/Jerusalem')::date = any(${[...new Set(received.map((p) => p.day))]}::date[])
          order by at
        `
      : [];
    for (const p of received) {
      const mine = points.filter((x) => x.device_id === p.device_id && x.day === p.day && Date.parse(x.at) >= Date.parse(p.received_at!));
      departed.set(key(p.day, p.device_id), departedAt(mine.map((x) => ({ at: x.at, lat: Number(x.lat), lng: Number(x.lng) })), depot));
    }
  }
  const out = new Map<string, TripInfo>();
  for (const p of plans) {
    const ids = (p.stops ?? []).filter((s) => !s.blocked && !s.skipped).flatMap((s) => s.noteIds).filter((id) => !/^(order|ext|task):/.test(id));
    const dep = departed.get(key(p.day, p.device_id)) ?? "";
    const state = tripState({ status: p.status, stops: (p.stops ?? []).length, receivedAt: p.received_at, departedAt: dep, notes: ids.length, shipped: ids.filter((id) => shipped.has(id)).length });
    out.set(key(p.day, p.device_id), { state, label: TRIP_LABEL[state], receivedAt: p.received_at ?? "", departedAt: dep });
  }
  return out;
}

export { key as tripKey };

/** מצב נסיעה למסכים: מודול LOGIX (logix_ops) כבוי = רק טיוטה/מאושר כמו קודם, בלי שאילתות נוספות ובלי "אצל הנהג/יצא/הסתיים" */
export async function tripStatesShown(sql: Sql, plantId: string, plans: TripPlanRow[], shown: boolean): Promise<Map<string, TripInfo>> {
  if (shown) return tripStates(sql, plantId, plans);
  const out = new Map<string, TripInfo>();
  for (const p of plans) {
    const state: TripState = !(p.stops ?? []).length ? "none" : p.status === "approved" ? "approved" : "draft";
    out.set(key(p.day, p.device_id), { state, label: TRIP_LABEL[state], receivedAt: "", departedAt: "" });
  }
  return out;
}

/**
 * לפני שינוי של המשרד או של הבוט בסידור: המשאיות/ימים שהשינוי נוגע בהם. סידור שהנהג כבר קיבל (אצל הנהג, יצא, הסתיים):
 * - אדם בלי סיבה: מתג כבוי — עובר, נרשם ביומן "בלי סיבה"; דולק — נחסם (REASON_NEEDED, המסך מבקש סיבה ושולח שוב).
 * - אדם עם סיבה: עובר, והסיבה ביומן.
 * - בוט: מתג כבוי — עובר עם אזהרה ביומן; דולק — נחסם גם עם סיבה (התוכנית: לבוט אסור לשנות סידור אחרי שהנהג קיבל).
 * מחזיר את האזהרות (ריק כשאין סידור נעול).
 */
/** הסידורים שהשינוי נוגע בהם והנהג כבר קיבל (אצל הנהג, יצא, הסתיים). lock = FOR UPDATE על שורות הסידור המאושרות (רק בתוך טרנזקציה) */
async function lockedPlans(sql: Sql, plantId: string, touched: { day: string; deviceId: string | null | undefined }[], lock: boolean): Promise<{ locked: TripPlanRow[]; states: Map<string, TripInfo> }> {
  const none = { locked: [], states: new Map<string, TripInfo>() };
  const pairs = [...new Set(touched.filter((t) => t.deviceId).map((t) => key(t.day, t.deviceId!)))];
  if (!pairs.length) return none;
  const found = lock
    ? await sql<TripPlanRow>`
        select device_id, day::text as day, status, stops, received_at::text as received_at from truck_day_plans
        where plant_id = ${plantId} and status = 'approved' and (day::text || '|' || device_id) = any(${pairs}::text[])
        order by device_id, day for update
      `
    : await sql<TripPlanRow>`
        select device_id, day::text as day, status, stops, received_at::text as received_at from truck_day_plans
        where plant_id = ${plantId} and status = 'approved' and (day::text || '|' || device_id) = any(${pairs}::text[])
      `;
  const rows = found.filter((r) => r.received_at);
  if (!rows.length) return none;
  const states = await tripStates(sql, plantId, rows);
  return { locked: rows.filter((r) => lockedState(states.get(key(r.day, r.device_id))!.state)), states };
}

/**
 * חייב לרוץ בתוך withTransaction, עם ה־sql של הטרנזקציה, והכתיבה של השינוי באותה טרנזקציה (LOGIX-1, 26.11):
 * נועל (FOR UPDATE) את שורות הסידור המאושרות, כך שהנהג לא מסמן "קיבלתי" (driver-app: update ... where status = 'approved' and received_at is null)
 * בין הבדיקה לכתיבה — הוא מחכה לסוף הטרנזקציה, ואז או שהסידור כבר לא מאושר (לא מסומן), או שהשינוי ראה אותו. מחוץ לטרנזקציה הנעילה משתחררת מיד ולא נועלת כלום.
 */
export async function guardLockedChange(sql: Sql, actor: DeliveryActor, change: string, touched: { day: string; deviceId: string | null | undefined }[], reason = ""): Promise<string[]> {
  const { locked, states } = await lockedPlans(sql, actor.plantId, touched, true);
  if (!locked.length) return [];
  const block = await logixSwitch(sql, actor.plantId, "logix_blocks");
  const why = reason.trim();
  if (block && (isBot(actor) || !why)) throw new MesError(isBot(actor) ? BOT_LOCKED : REASON_NEEDED);
  const names = new Map((await sql<{ id: string; name: string }>`select id, name from driver_devices where plant_id = ${actor.plantId} and id = any(${locked.map((r) => r.device_id)}::text[])`).map((d) => [d.id, d.name]));
  const trucks = locked.map((r) => `${names.get(r.device_id) ?? r.device_id} ${fmtDate(r.day)} (${states.get(key(r.day, r.device_id))!.label})`);
  const warning = isBot(actor) ? "הבוט שינה סידור שהנהג כבר קיבל" : why ? "" : "שינוי בלי סיבה בסידור שהנהג כבר קיבל";
  await logUserAction(sql, actor, "lockedChange", { change, trucks, reason: why, warning });
  // DISPATCH-V2 (the owner 1.12): שינוי בסידור שהנהג כבר קיבל מעלה את מספר הגרסה, והאפליקציה מראה "המסלול עודכן". באותה טרנזקציה: שינוי שנכשל לא מעלה
  for (const r of locked) await sql`update truck_day_plans set revision = revision + 1, revised_at = now() where plant_id = ${actor.plantId} and device_id = ${r.device_id} and day = ${r.day}::date`;
  return warning ? [`${warning}: ${trucks.join(", ")}`] : [];
}

/**
 * בדיקה מוקדמת בלבד, בלי נעילה ובלי יומן: לפני עבודה יקרה מחוץ לטרנזקציה (קריאה לגוגל בחישוב סידור), כדי שסירוב לא יעלה כסף.
 * זורק בדיוק כמו guardLockedChange כשהמתג logix_blocks דולק. הבדיקה הקובעת היא guardLockedChange בתוך הטרנזקציה של הכתיבה.
 */
export async function refuseLockedChange(sql: Sql, actor: DeliveryActor, touched: { day: string; deviceId: string | null | undefined }[], reason = ""): Promise<void> {
  const { locked } = await lockedPlans(sql, actor.plantId, touched, false);
  if (!locked.length || !(await logixSwitch(sql, actor.plantId, "logix_blocks"))) return;
  if (isBot(actor) || !reason.trim()) throw new MesError(isBot(actor) ? BOT_LOCKED : REASON_NEEDED);
}

/** בדיקות לפני אישור סידור (שלב 4): קיבולת (+נגרר), תעודה שמשובצת גם ביום אחר, רכב לא פעיל. ריק = אין בעיה */
export async function approvalChecks(sql: Sql, plantId: string, day: string, deviceId: string): Promise<string[]> {
  const problems: string[] = [];
  const dev = (await sql<{ name: string; active: boolean; revoked: boolean }>`
    select name, active, revoked_at is not null as revoked from driver_devices where id = ${deviceId} and plant_id = ${plantId}
  `)[0];
  if (!dev || dev.revoked || !dev.active) problems.push(`הרכב ${dev?.name ?? ""} לא פעיל (מוסתר או נותק)`.replace("  ", " "));
  const [{ planChecks }, { weekAssignmentConflicts }] = await Promise.all([import("@/lib/mes/deliveries.server"), import("@/lib/mes/week-assignment-conflicts.server")]);
  const check = (await planChecks(sql, plantId, day)).find((c) => c.deviceId === deviceId);
  if (check && check.pallets > check.capacity) problems.push(`קיבולת: ${check.pallets} משטחים, ובמשאית ${check.capacity}${check.trailer ? " עם הנגרר" : check.trailerPallets ? " (בלי נגרר)" : ""}`);
  for (const c of await weekAssignmentConflicts(sql, plantId, day, day)) {
    if (!c.assignments.some((a) => a.day === day && a.deviceId === deviceId)) continue;
    const other = c.assignments.filter((a) => !(a.day === day && a.deviceId === deviceId));
    problems.push(`תעודה ${c.document} (${c.customer}) משובצת גם ב־${other.map((a) => `${fmtDate(a.day)} · ${a.truck}`).join(", ")}`);
  }
  return problems;
}

// ───────────── הודעה לסוכן ─────────────

export type PlanMove = { orderId: string; before: { day: string; deviceId: string } | null; after: { day: string; deviceId: string } | null };

/**
 * היום או המשאית של הזמנה השתנו (שיבוץ ראשון לא נחשב שינוי): משימה לסוכן של הלקוח (customers.agent_user_id).
 * משימה פתוחה אחת לכל הזמנה (rule_id logix-agent:<order>), וכל שינוי נוסף כשורה. רק כשהמתג logix_agent_notify דולק.
 */
export async function notifyAgents(sql: Sql, actor: DeliveryActor, moves: PlanMove[]): Promise<number> {
  const changed = moves.filter((m) => m.before && (!m.after || m.before.day !== m.after.day || m.before.deviceId !== m.after.deviceId));
  if (!changed.length || !(await logixSwitch(sql, actor.plantId, "logix_agent_notify"))) return 0;
  const orders = await sql<{ id: string; job_no: string; customer: string; agent: string | null }>`
    select o.id, o.job_no, o.customer, c.agent_user_id as agent from orders o left join customers c on c.plant_id = o.plant_id and c.name = o.customer
    where o.plant_id = ${actor.plantId} and o.id = any(${[...new Set(changed.map((m) => m.orderId))]}::text[])
  `;
  const devices = [...new Set(changed.flatMap((m) => [m.before?.deviceId, m.after?.deviceId]).filter((x): x is string => Boolean(x)))];
  const names = new Map((await sql<{ id: string; name: string }>`select id, name from driver_devices where id = any(${devices}::text[]) and plant_id = ${actor.plantId}`).map((d) => [d.id, d.name]));
  const where = (p: { day: string; deviceId: string }) => `${fmtDate(p.day)} · ${names.get(p.deviceId) ?? "משאית"}`;
  let n = 0;
  for (const m of changed) {
    const o = orders.find((x) => x.id === m.orderId);
    if (!o?.agent) continue;
    const line = `${where(m.before!)} ← ${m.after ? where(m.after) : "הוצאה מהשיבוץ"} (${actor.displayName})`;
    const rule = `logix-agent:${o.id}`;
    const open = (await sql<{ id: string }>`select id from tasks where plant_id = ${actor.plantId} and rule_id = ${rule} and status <> 'done' order by created_at desc limit 1`)[0];
    if (open) {
      await sql`update tasks set description = concat_ws(chr(10), nullif(description, ''), ${line}::text), updated_at = now() where id = ${open.id}`;
    } else {
      await sql`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_user_id, start_date, rule_id, kind, customer, created_by, created_by_name)
        values (${crypto.randomUUID()}, ${actor.plantId}, ${`שינוי באספקה: פקע ${o.job_no} · ${o.customer}`}, ${line}, 'todo', 'normal', ${o.agent}, ${israelYmd()}::date, ${rule}, 'logix_agent_change', ${o.customer}, ${actor.userId}, ${actor.displayName})
      `;
    }
    n++;
  }
  return n;
}

/** ההזמנות של תעודות (שיבוץ תעודה למשאית אחרת באותו יום, או הוצאה) */
export async function noteMoves(sql: Sql, plantId: string, day: string, deliveryIds: string[], to: string): Promise<PlanMove[]> {
  if (!deliveryIds.length) return [];
  const rows = await sql<{ order_id: string; device_id: string }>`
    select distinct l.order_id, a.device_id from truck_assignments a join delivery_lines l on l.delivery_id = a.delivery_id
    where a.plant_id = ${plantId} and a.day = ${day}::date and a.delivery_id = any(${deliveryIds}::text[])
  `;
  return rows.map((r) => ({ orderId: r.order_id, before: { day, deviceId: r.device_id }, after: to ? { day, deviceId: to } : null }));
}

// ───────────── OTIF ─────────────

const MAX_DAYS = 400;

/**
 * OTIF (שלב 5), קריאה בלבד: הזמנות שהמסירה שלהן (השלמת הכמות, או המסירה האחרונה) בטווח. נמסר = תעודה שנחתמה (shipped, kind note),
 * ביום של החתימה (ואחרת של היציאה) בשעון ישראל; מסירה חלקית = הכמות שנמסרה (rules/logix-delivered). מובטח: promised_dates (status promised), ובלי שורה כזו orders.due_date.
 */
export async function otifLines(sql: Sql, plantId: string, from: string, to: string, tolerance = 0): Promise<{ lines: OtifLine[]; promisedTable: boolean }> {
  if (Date.parse(to) - Date.parse(from) > MAX_DAYS * 86_400_000) throw new MesError(`עד ${MAX_DAYS} ימים בדוח אחד`);
  // "נמסר" = ההגדרה המשותפת (rules/logix-delivered): מסירה חלקית שהוחלה בחתימה נספרת לפי מה שנמסר, לא לפי מה שהונפק
  const rows = (await sql.query(
    `with done as (${deliveredLinesSql("$1")})
     select order_id, day::text as day, sum(qty)::int as qty from done
     where order_id in (select order_id from done where day between $2::date and $3::date)
     group by order_id, day`,
    [plantId, from, to],
  )) as { order_id: string; day: string; qty: number }[];
  const ids = [...new Set(rows.map((r) => r.order_id))];
  if (!ids.length) return { lines: [], promisedTable: await hasPromised(sql) };
  const [orders, promisedTable] = await Promise.all([
    sql<{ id: string; job_no: string; customer: string; qty_ordered: number; due: string | null }>`
      select id, job_no, customer, qty_ordered, due_date::text as due from orders where plant_id = ${plantId} and id = any(${ids}::text[])
    `,
    hasPromised(sql),
  ]);
  // promised_dates (מיגרציה 0285, LOGIX שלב 2) כבר ב־main: הזמנה עם תאריך מובטח (status promised) נמדדת מולו; הזמנה בלי שורה כזו — מול תאריך האספקה שלה.
  // hasPromised (to_regclass) נשאר רק למסד שעוד לא קיבל את 0285
  const promised = new Map<string, string>();
  if (promisedTable) {
    const p = (await sql.query(
      `select order_id, min(promised)::text as promised from promised_dates where plant_id = $1 and status = 'promised' and promised is not null and order_id = any($2::text[]) group by order_id`,
      [plantId, ids],
    )) as { order_id: string; promised: string }[];
    for (const r of p) promised.set(r.order_id, r.promised);
  }
  const lines = orders.map((o) => {
    const p = promised.get(o.id) ?? "";
    const order: OtifOrder = {
      orderId: o.id,
      jobNo: o.job_no,
      customer: o.customer,
      ordered: Number(o.qty_ordered),
      promised: p || o.due || "",
      promisedFrom: p ? "promised" : o.due ? "due" : "",
      deliveries: rows.filter((r) => r.order_id === o.id).map((r) => ({ day: r.day, qty: Number(r.qty) })),
    };
    return otifLine(order, tolerance);
  });
  return { lines: lines.filter((l) => l.deliveredDay >= from && l.deliveredDay <= to).sort((a, b) => a.deliveredDay.localeCompare(b.deliveredDay) || a.jobNo.localeCompare(b.jobNo)), promisedTable };
}

async function hasPromised(sql: Sql): Promise<boolean> {
  return Boolean((await sql<{ t: string | null }>`select to_regclass('promised_dates')::text as t`)[0]?.t);
}
