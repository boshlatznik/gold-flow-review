/**
 * לוח סידור משלוחים (בעלים 17.11: "לא מספיק נח ואינטואיטיבי ... תבצע את הכל ברצף מתוכנן לפרטי פרטים").
 * שיבוץ של כמה תעודות בבת אחת, סימון "נמסרה" בלי חתימה, מצב חי של המשאיות, בקשות שינוי מסלול מהנהגים, וסוג הטלפון.
 */
import { createServerFn, createServerOnlyFn } from "@tanstack/react-start";
import type { DeliveryActor } from "@/lib/mes/delivery-actions.server";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import type { PlanStop } from "@/lib/mes/rules/route-plan";
import { MesError, obj, requireManager, requireMember, requireModule, settle, str, type Result } from "./core";
import { hasRole } from "@/lib/mes/rules/roles";
import { WHERE_ROLES } from "@/lib/mes/rules/truck-where";
import type { PlanMove } from "@/lib/mes/logix.server";
import { readPartKey } from "@/lib/mes/rules/job-parts";
import { cleanCoord } from "@/lib/mes/rules/place-search";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const deliveryActionsServer = () => import("@/lib/mes/delivery-actions.server");
const logixServer = () => import("@/lib/mes/logix.server");

const ymd = (v: unknown) => {
  const s = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : israelYmd();
};
const ids = (v: unknown, max = 100) => (Array.isArray(v) ? [...new Set(v.map((x) => str(x, 120)).filter(Boolean))].slice(0, max) : []);

async function server() {
  return import("@/lib/mes/dispatch.server");
}
async function planServer() {
  return import("@/lib/mes/truck-plan.server");
}
async function noteDay() {
  return import("@/lib/mes/note-day.server");
}
/** LOGIX שלב 1: שריון בצל (מתג logix.shadow, כבוי כברירת מחדל) */
async function reserve() {
  return import("@/lib/mes/pallet-reserve.server");
}
const orderIdsOf = (keys: string[], read: (k: string) => { orderId: string } | null) => [...new Set(keys.map((k) => read(k)?.orderId).filter((x): x is string => Boolean(x)))];

/** כמה תעודות למשאית אחת (deviceId "" = הוצאה מהמשאית). משאית שתעודה יצאה ממנה מתעדכנת מיד; משאית שקיבלה מסומנת לחישוב */
/** בדיקת הקלט — משותפת למסך ולבוט */
export const assignTrucksInput = (input: unknown) => {
    const o = obj(input);
    return { day: ymd(o.day), ids: ids(o.ids), deviceId: str(o.deviceId, 80), reason: str(o.reason, 200) };
  };

/** תעודות / פקעות של לקוח עם "נדרשת בחירת כתובת" שעוד לא נבחרה להן כתובת מהרשימה (מקום מהכרטיס, או חדש שנכנס אליו) */
export async function addressPickNeeded(sql: Sql, plantId: string, ids: string[]): Promise<{ key: string; customer: string }[]> {
  const s = await server();
  const jobKeys = ids.filter((id) => id.startsWith("order:"));
  const noteIds = ids.filter((id) => !id.startsWith("order:"));
  const notes = noteIds.length ? await sql<{ id: string; customer: string; loc: string | null }>`select id, customer, ship_location_id as loc from deliveries where plant_id = ${plantId} and status = 'issued' and id = any(${noteIds}::text[])` : [];
  const jobs: { key: string; customer: string; loc: string | null }[] = [];
  // two reads for all the jobs, not two per job (audit 2026-12, PR-6); (plant, order, part) is unique in truck_planned_jobs
  const keyed = jobKeys.flatMap((key) => {
    const k = s.readPartKey(key);
    return k ? [{ key, k }] : [];
  });
  const orderIds = [...new Set(keyed.map((x) => x.k.orderId))];
  const customers = new Map(
    (orderIds.length ? await sql<{ id: string; customer: string }>`select id, customer from orders where plant_id = ${plantId} and id = any(${orderIds}::text[])` : []).map((o) => [o.id, o.customer]),
  );
  const locs = new Map(
    (orderIds.length ? await sql<{ order_id: string; part: number; loc: string | null }>`select order_id, part, ship_location_id as loc from truck_planned_jobs where plant_id = ${plantId} and order_id = any(${orderIds}::text[])` : []).map((r) => [
      `${r.order_id}:${Number(r.part)}`,
      r.loc,
    ]),
  );
  for (const { key, k } of keyed) {
    const customer = customers.get(k.orderId);
    if (customer !== undefined) jobs.push({ key, customer, loc: locs.get(`${k.orderId}:${k.part}`) ?? null });
  }
  const all = [...notes.map((n) => ({ key: n.id, customer: n.customer, loc: n.loc })), ...jobs];
  const { pickCustomers } = await import("./address-pick");
  const flagged = await pickCustomers(sql, plantId, all.map((a) => a.customer));
  return all.filter((a) => flagged.has(a.customer) && !a.loc).map((a) => ({ key: a.key, customer: a.customer }));
}

/** המסך שואל לפני השיבוץ: לאילו מהנבחרים צריך לבחור כתובת (המקום נקבע אחר כך ב־setDeliveryPlace) */
export const addressPickNeeds = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ids: ids(obj(input).ids) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ key: string; customer: string }[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return addressPickNeeded(await getSql(), member.plantId, data.ids);
    });
  });

/** הפעולה עצמה — אותה פעולה מהמסך (assignTrucks) ומהבוט (/api/bot) */
export const assignTrucksCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof assignTrucksInput>): Promise<{ moved: number }> => {
  if (!data.ids.length) throw new MesError("לא נבחרו תעודות");
  const sql = await getSql();
  const plan = await planServer();
  if (data.deviceId) await plan.deviceName(sql, member.plantId, data.deviceId);
  // the owner 3.12: only a device that drives carries a route; a dispatcher's / warehouse worker's phone is never a truck (rules/route-devices.ts)
  if (data.deviceId && !(await (await import("@/lib/mes/route-devices.server")).routeDevices(sql, member.plantId)).some((d) => d.id === data.deviceId)) {
    throw new MesError("המכשיר הזה לא נוהג: משבצים רק למשאית או לטלפון של נהג");
  }
  // פקעות בלי תעודה (order:...) משובצות מראש; השאר תעודות
  const jobKeys = data.ids.filter((id) => id.startsWith("order:"));
  // DISPATCH-V2: משימות לנהג (task:<id>) — נגררות ומשובצות כמו כל תחנה
  const taskIds = data.ids.filter((id) => id.startsWith("task:")).map((id) => id.slice(5));
  await assertStockKeysAssignable(sql, member.plantId, jobKeys, data.deviceId); // לפני כל כתיבה
  const docs = await sql<{ id: string; delivery_method: string }>`select id, delivery_method from deliveries where plant_id = ${member.plantId} and status = 'issued' and id = any(${data.ids.filter((id) => !id.startsWith("order:") && !id.startsWith("task:"))}::text[])`;
  if (!docs.length && !jobKeys.length && !taskIds.length) throw new MesError("התעודות כבר לא ממתינות למשלוח");
  // איסוף עצמי (rules/delivery-method): תעודה או פקע של הזמנה כזו לא נכנסות לסידור משאית. הוצאה מהמשאית (deviceId ריק) תמיד מותרת
  if (data.deviceId) {
    // per part (0335): the part's own method, else the order's. A sibling part of a pickup part can still go by truck
    const pickupParts = await (await server()).pickupPartKeys(sql, member.plantId, jobKeys);
    if (docs.some((d) => d.delivery_method === "pickup") || pickupParts.length) throw new MesError("איסוף עצמי — לא משובץ למשאית (הלקוח אוסף במפעל)");
  }
  // לקוח שנדרשת בו בחירת כתובת (הבעלים 30.11): משבצים רק אחרי שנבחרה כתובת מוכרת. הוצאה מהמשאית תמיד מותרת
  if (data.deviceId) {
    const need = await addressPickNeeded(sql, member.plantId, data.ids.filter((id) => !id.startsWith("task:")));
    if (need.length) throw new MesError(`נדרשת בחירת כתובת ל${[...new Set(need.map((n) => n.customer))].join(", ")}: בוחרים מקום מהרשימה או כתובת חדשה`);
  }
  const nd = await noteDay();
  // LOGIX 0 באג 1: תעודה שיצאה ביום שעבר ולא נחתמה ("לא ידוע") — הבוט לא משבץ אותה; אדם רק כשהמתג כבוי או אחרי "הסחורה כאן"
  if (data.deviceId) await nd.assertAssignable(sql, member, docs.map((d) => d.id));
  const r = await reserve();
  // מתג הצל דולק: השריון באותה טרנזקציה, ותביעה כפולה מבטלת הכול. כבוי: אותה פעולה בלי שריון
  const shadow = jobKeys.length > 0 && (await r.switchOn(sql, member.plantId, "logix.shadow"));
  // טרנזקציה אחת: חלקי פקע ותעודות נכתבים יחד או לא בכלל. בדיקת הסידור הנעול בתוכה (guardLockedChange נועל את שורות הסידור)
  const run = () =>
    withTransaction(async (tx) => {
      const before = await tx<{ device_id: string }>`
        select distinct device_id from truck_assignments where day = ${data.day}::date and delivery_id = any(${docs.map((d) => d.id)}::text[]) and device_id <> ${data.deviceId}
      `;
      // LOGIX שלבים 4–5, לפני הכתיבה: סידור שהנהג קיבל (סיבה ביומן / חסימה), ומה השתנה לכל הזמנה (הודעה לסוכן)
      const jobsBefore = await jobPlaces(tx, member.plantId, jobKeys);
      const tasksBefore = taskIds.length
        ? (await tx<{ day: string; device_id: string }>`select assigned_day::text as day, device_id from truck_tasks where plant_id = ${member.plantId} and id = any(${taskIds}::text[]) and device_id is not null and assigned_day is not null`).map((t) => ({ day: t.day, deviceId: t.device_id }))
        : [];
      await (await logixServer()).guardLockedChange(tx, member, "assignTrucks", [{ day: data.day, deviceId: data.deviceId }, ...before.map((b) => ({ day: data.day, deviceId: b.device_id })), ...jobsBefore.map((j) => j.before), ...tasksBefore], data.reason);
      const moves: PlanMove[] = [
        ...(await (await logixServer()).noteMoves(tx, member.plantId, data.day, docs.map((d) => d.id), data.deviceId)).filter((m) => m.before?.deviceId !== data.deviceId),
        ...jobsBefore.map((j) => ({ orderId: j.orderId, before: j.before, after: data.deviceId ? { day: data.day, deviceId: data.deviceId } : null })),
      ];
      const jobsLeft = jobKeys.length ? await assignJobs(tx, member.plantId, data.day, jobKeys, data.deviceId) : [];
      if (taskIds.length) jobsLeft.push(...(await (await import("@/lib/mes/truck-tasks.server")).placeTasks(tx, member.plantId, taskIds, data.day, data.deviceId)));
      if (shadow) {
        const s = await server();
        for (const orderId of orderIdsOf(jobKeys, s.readPartKey)) await r.claimPallets(tx, member.plantId, { kind: "part", orderId }, member.displayName);
      }
      // LOGIX 0 באג 6: כותב אחד (placeNoteOnDay): התעודה יוצאת מכל יום אחר מהיום והלאה
      const otherDays: { deviceId: string; day: string }[] = [];
      for (const d of docs) otherDays.push(...(await nd.placeNoteOnDay(tx, member, d.id, data.day, data.deviceId, "update", data.reason)).otherDays);
      if (data.deviceId) {
        await tx`update truck_day_plans set stale = true, status = case when status = 'approved' and received_at is not null then status else 'draft' end, approved_at = case when status = 'approved' and received_at is not null then approved_at else null end, approved_by_name = case when status = 'approved' and received_at is not null then approved_by_name else '' end where plant_id = ${member.plantId} and day = ${data.day}::date and device_id = ${data.deviceId} and jsonb_array_length(stops) > 0`;
      }
      return { before, moves, jobsLeft, otherDays };
    });
  const { before, moves, jobsLeft, otherDays } = shadow ? await r.withReserveReview(run) : await run();
  for (const b of before) await plan.afterNoteRemoved(sql, member.plantId, b.device_id, data.day);
  for (const j of jobsLeft) await plan.afterNoteRemoved(sql, member.plantId, j.deviceId, j.day);
  await (await server()).refreshTrucks(sql, member.plantId, otherDays);
  await (await logixServer()).notifyAgents(sql, member, moves);
  await (await deliveryActionsServer()).logUserAction(sql, member, "assignTrucks", data);
  return { moved: docs.length + jobKeys.length + taskIds.length };
});

export const assignTrucks = createServerFn({ method: "POST" })
  .validator(assignTrucksInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ moved: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return assignTrucksCore(member, data);
    });
  });

/** סימון "נמסרה" בלי חתימה, לכמה תעודות (סופקה במערכת הישנה, בלי חתימה, הלקוח אסף) */
/** בדיקת הקלט — משותפת למסך ולבוט */
export const markDeliveredInput = (input: unknown) => {
    const o = obj(input);
    return { ids: ids(o.ids, 60), reason: str(o.reason, 80) };
  };

/** הפעולה עצמה — אותה פעולה מהמסך (markDelivered) ומהבוט (/api/bot) */
export const markDeliveredCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof markDeliveredInput>): Promise<{ marked: string[] }> => {
  // הבעלים 17.11 ו־LOGIX 0 באג 5: "נמסרה" בלי חתימה רק לאדם. אין לבוט פעולה כזו, וגם הליבה דוחה אותו
  if ((await deliveryActionsServer()).isBot(member)) throw new MesError("רק אדם מסמן תעודה כנמסרה בלי חתימה");
  const sql = await getSql();
  const s = await server();
  if (!(s.DELIVERED_REASONS as readonly string[]).includes(data.reason)) throw new MesError("בוחרים למה התעודה סומנה כנמסרה");
  if (!data.ids.length) throw new MesError("לא נבחרו תעודות");
  const trucks: { deviceId: string; day: string }[] = [];
  const marked = await withTransaction(async (sql) => {
    const out: string[] = [];
    for (const id of data.ids) {
      const r = await s.deliverWithoutSignature(sql, member, id, data.reason, "manual");
      if (r) {
        out.push(r.docNo);
        trucks.push(...r.trucks);
      }
    }
    return out;
  });
  await s.refreshTrucks(await getSql(), member.plantId, trucks);
  await (await deliveryActionsServer()).logUserAction(sql, member, "markDelivered", data);
  return { marked };
});

export const markDelivered = createServerFn({ method: "POST" })
  .validator(markDeliveredInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ marked: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return markDeliveredCore(member, data);
    });
  });

/**
 * LOGIX 0 באג 1: "הסחורה כאן, לשבץ מחדש". תעודה במצב "לא ידוע, ממתינה לאישור מסירה" חוזרת לשיבוץ רק בפעולת אדם מתועדת.
 * היומן (delivery_actions, action = 'replanHere') הוא מקור האמת, ועוד שורה ביומן התעודה. הבוט לא יכול.
 */
export const replanHereInput = (input: unknown) => ({ ids: ids(obj(input).ids, 60) });

export const replanHereCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof replanHereInput>): Promise<{ replanned: string[] }> => {
  if ((await deliveryActionsServer()).isBot(member)) throw new MesError("רק אדם מחזיר לשיבוץ תעודה שלא ידוע אם נמסרה");
  if (!data.ids.length) throw new MesError("לא נבחרו תעודות");
  const sql = await getSql();
  const nd = await noteDay();
  const open = await nd.unconfirmedNotes(sql, member.plantId, data.ids);
  if (!open.size) throw new MesError("התעודות כבר לא ממתינות לאישור מסירה");
  const list = [...open.values()];
  await withTransaction(async (tx) => {
    for (const u of list) {
      await tx`
        insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${u.deliveryId}, 'note', ${`הסחורה כאן, לשבץ מחדש: יצאה ב־${u.day}${u.truck ? ` ב${u.truck}` : ""} ולא נחתמה`.slice(0, 500)}, ${member.displayName})
      `;
    }
    await (await deliveryActionsServer()).logUserAction(tx, member, "replanHere", data, list.map((u) => u.deliveryId), { strict: true });
  });
  return { replanned: list.map((u) => u.docNo) };
});

export const replanHere = createServerFn({ method: "POST" })
  .validator(replanHereInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ replanned: string[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return replanHereCore(member, data);
    });
  });

export type RequestView = {
  id: string;
  deviceId: string;
  truck: string;
  kind: "order" | "skip" | "arrived";
  kindLabel: string;
  reason: string;
  status: string;
  createdAt: string;
  decidedBy: string;
  before: string[];
  after: string[];
};

export type DispatchLive = { live: import("@/lib/mes/dispatch.server").TruckLive[]; requests: RequestView[]; /** DISPATCH-V2: משאיות שעומדות הרבה זמן רחוק מתחנה */ alerts: import("@/lib/mes/dispatch.server").StopAlertRow[] };

/** מה שמתרענן על המסך: איפה כל משאית, כמה נמסר, ובקשות מהנהגים */
export const dispatchLive = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ day: ymd(obj(input).day) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DispatchLive>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // positions: the dispatch screen's roles only (owner always); a location never reaches sales / print / prepress
      if (!hasRole(member, ...WHERE_ROLES)) throw new MesError("מיקום המשאיות שמור לבעלים ולמנהל משלוחים");
      const sql = await getSql();
      const s = await server();
      const [live, rows, plans, names] = await Promise.all([
        s.trucksLive(sql, member.plantId, data.day),
        sql<{ id: string; device_id: string; kind: "order" | "skip" | "arrived"; reason: string; status: string; created_at: string; decided_by_name: string; keys: string[]; before_keys: string[] }>`
          select id, device_id, kind, reason, status, created_at::text as created_at, decided_by_name, keys, before_keys from route_requests
          where plant_id = ${member.plantId} and day = ${data.day}::date and status in ('pending', 'approved', 'declined') order by (status = 'pending') desc, created_at desc limit 20
        `,
        sql<{ device_id: string; stops: PlanStop[] }>`select device_id, stops from truck_day_plans where plant_id = ${member.plantId} and day = ${data.day}::date`,
        sql<{ id: string; name: string }>`select id, name from driver_devices where plant_id = ${member.plantId}`,
      ]);
      const label = (deviceId: string, keys: string[]) => {
        const stops = plans.find((p) => p.device_id === deviceId)?.stops ?? [];
        return keys.map((k) => stops.find((st) => st.key === k)?.customer ?? "").filter(Boolean);
      };
      return {
        live,
        requests: rows.map((r) => ({
          id: r.id,
          deviceId: r.device_id,
          truck: names.find((n) => n.id === r.device_id)?.name ?? "",
          kind: r.kind,
          kindLabel: s.REQUEST_KIND_LABEL[r.kind] ?? r.kind,
          reason: r.reason,
          status: r.status,
          createdAt: r.created_at,
          decidedBy: r.decided_by_name,
          before: label(r.device_id, r.before_keys),
          after: label(r.device_id, r.keys),
        })),
        alerts: await s.stopAlerts(sql, member.plantId, data.day),
      };
    });
  });

/** בדיקת הקלט — משותפת למסך ולבוט */
export const decideRouteRequestInput = (input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), approve: o.approve === true };
  };

/** הפעולה עצמה — אותה פעולה מהמסך (decideRouteRequest) ומהבוט (/api/bot) */
export const decideRouteRequestCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof decideRouteRequestInput>): Promise<boolean | { proposed: true }> => {
  if ((await deliveryActionsServer()).isBot(member)) {
    await withTransaction(async (sql) => {
      // The human decision locks this same request before closing its task.
      const req = (await sql<{ status: string; task_id: string | null }>`
        select status, task_id from route_requests
        where plant_id = ${member.plantId} and id = ${data.id} for update
      `)[0];
      if (!req || req.status !== "pending") throw new MesError("כבר הוחלט על הבקשה, או שהנהג שלח בקשה חדשה יותר");
      const task = req.task_id && (await sql<{ description: string | null }>`
        select description from tasks where plant_id = ${member.plantId} and id = ${req.task_id} for update
      `)[0];
      if (!task) throw new MesError("לבקשת הנהג אין משימה זמינה להצגת ההמלצה למשרד");

      // One recorded recommendation per choice and request. Retrying a recorded
      // choice acknowledges the existing task entry without appending another.
      // The route request is locked above; retries across bot identities are
      // serialized here without using a non-UUID audit ID.
      const prefix = `הבוט ממליץ: ${data.approve ? "לאשר" : "לדחות"} (`;
      const recorded = await sql<{ ids: unknown }>`
        select ids from delivery_actions where plant_id = ${member.plantId}
        and action = 'proposeRouteRequest' and input = ${JSON.stringify(data)}::jsonb and ok limit 2
      `;
      if (recorded.length) {
        // Never acknowledge an invisible or moved recommendation as successful.
        // Older events have no task ID. The current task text cannot prove which task received them.
        const ids = recorded[0].ids;
        if (recorded.length !== 1 || !Array.isArray(ids) || ids.length !== 2 || ids[0] !== data.id || !ids[1]) {
          throw new MesError("לא ניתן לאמת את משימת המקור של ההמלצה הקודמת. נדרשת בדיקת משרד");
        }
        if (ids[1] !== req.task_id || !task.description?.includes(prefix)) {
          throw new MesError("המלצת הבוט הקודמת אינה מוצגת במשימה הנוכחית; נדרשת בדיקת משרד");
        }
        return;
      }
      const eventId = crypto.randomUUID();
      await sql`
        insert into delivery_actions (id, plant_id, actor_kind, actor_id, actor_name, action, method, input, ok, status, ids)
        values (${eventId}, ${member.plantId}, 'bot', ${member.userId}, ${member.displayName}, 'proposeRouteRequest',
                'POST', ${JSON.stringify(data)}::jsonb, true, 200, ${JSON.stringify([data.id, req.task_id])}::jsonb)
      `;
      const line = `${prefix}${fmtTime(new Date())})`;
      const updated = await sql`
        update tasks set description = concat_ws(chr(10), nullif(description, ''), ${line}::text)
        where id = ${req.task_id} and plant_id = ${member.plantId} returning id
      `;
      if (!updated.length) throw new MesError("לא ניתן היה לשמור את ההמלצה במשימת המשרד");
    });
    return { proposed: true };
  }
  const s = await server();
  const done = await withTransaction((sql) => s.decideRouteRequest(sql, member.plantId, data.id, data.approve, member.displayName));
  if (!done) throw new MesError("כבר הוחלט על הבקשה, או שהנהג שלח בקשה חדשה יותר");
  await (await deliveryActionsServer()).logUserAction(await getSql(), member, "decideRouteRequest", data);
  return true;
});

export const decideRouteRequest = createServerFn({ method: "POST" })
  .validator(decideRouteRequestInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean | { proposed: true }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return decideRouteRequestCore(member, data);
    });
  });

/** טלפון של עבודה: המעקב מתחיל לבד בשעות העבודה. אישי: רק בלחיצה (בעלים 17.11) */
export const setPhoneKind = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { deviceId: str(o.deviceId, 80), kind: o.kind === "work" ? ("work" as const) : o.kind === "vehicle" ? ("vehicle" as const) : ("personal" as const) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // a company device in the vehicle, always sending (the owner 2.12): the owner and administration only, and only with the new app on
      if (data.kind === "vehicle") {
        requireModule(member, "new_app");
        if (!hasRole(member, "admin")) throw new MesError("מכשיר חברה ברכב: לבעלים ולאדמיניסטרציה");
      }
      const sql = await getSql();
      const r = await sql`update driver_devices set phone_kind = ${data.kind} where id = ${data.deviceId} and plant_id = ${member.plantId} and revoked_at is null returning id`;
      if (!r[0]) throw new MesError("הטלפון לא נמצא");
      await (await deliveryActionsServer()).logUserAction(sql, member, "setPhoneKind", data);
      return true;
    });
  });

/** מקום על המפה לתעודות שעוד אין להן (עד 25 בכל פעם, לפי המכסה של איתור כתובות) */
export const locateNotes = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ids: ids(obj(input).ids, 25) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ found: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const plan = await planServer();
      let found = 0;
      for (const id of data.ids) if (await plan.locateNote(sql, member.plantId, id)) found++;
      return { found };
    });
  });

/** סידור של משאית ביום מסוים צריך חישוב חדש (שיבוץ, פיצול או מקום השתנה) */
async function staleFor(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, day: string, deviceId: string | null | undefined) {
  if (!deviceId) return;
  await sql`update truck_day_plans set stale = true, status = case when status = 'approved' and received_at is not null then status else 'draft' end, approved_at = case when status = 'approved' and received_at is not null then approved_at else null end, approved_by_name = case when status = 'approved' and received_at is not null then approved_by_name else '' end where plant_id = ${plantId} and day = ${day}::date and device_id = ${deviceId} and jsonb_array_length(stops) > 0`;
}

/** איפה כל חלק משובץ עכשיו (לפני שינוי) — רק חלקים עם משאית */
async function jobPlaces(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, keys: string[]): Promise<{ orderId: string; before: { day: string; deviceId: string } }[]> {
  const parts = keys.map(readPartKey).filter((k): k is { orderId: string; part: number } => Boolean(k));
  if (!parts.length) return [];
  const rows = await sql<{ order_id: string; part: number; day: string; device_id: string }>`
    select order_id, part, day::text as day, device_id from truck_planned_jobs
    where plant_id = ${plantId} and device_id is not null and (order_id || ':' || part) = any(${parts.map((p) => `${p.orderId}:${p.part}`)}::text[])
  `;
  return rows.map((r) => ({ orderId: r.order_id, before: { day: r.day, deviceId: r.device_id } }));
}

/**
 * מחסן סופרמרקט (rules/supply-mode.ts): הזמנת stock משובצת למשאית רק עם משטח שלוקט למשיכה פתוחה (waitingJobs מסנן לפי משטח). חל גם על הבוט.
 * הבדיקה של כל המפתחות קודמת לכל כתיבה, כך ששורה נדחית לא משאירה קודמות משובצות. הוצאה ממשאית (deviceId "") תמיד מותרת.
 */
export async function assertStockKeysAssignable(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, keys: string[], deviceId: string): Promise<void> {
  if (!deviceId || !keys.length) return;
  const s = await server();
  const wanted = keys.map((key) => s.readPartKey(key)).filter((k): k is { orderId: string; part: number } => Boolean(k));
  if (!wanted.length) return;
  const stock = await sql<{ id: string; job_no: string }>`select id, job_no from orders where plant_id = ${plantId} and supply_mode = 'stock' and id = any(${[...new Set(wanted.map((k) => k.orderId))]}::text[])`;
  if (!stock.length) return;
  // לפי חלק, לא לפי הזמנה: waitingJobs מחזיר רק משטחים שנאספו למשיכה פתוחה, וחלק בלי משטח כזה נחסם גם כשחלק אחר של אותה הזמנה כן נאסף
  const jobs = await s.waitingJobs(sql, plantId);
  const refused = wanted.flatMap((k) => {
    const order = stock.find((o) => o.id === k.orderId);
    if (!order) return [];
    const job = jobs.find((j) => j.orderId === k.orderId);
    return job && s.palletsOfPart(job, k.part).length > 0 ? [] : [k.part > 1 ? `${order.job_no} (חלק ${k.part})` : order.job_no];
  });
  if (refused.length) throw new MesError(`הזמנת סופרמרקט (${[...new Set(refused)].join(", ")}): אפשר לשבץ רק משטח שלוקט למשיכה פתוחה. לא שובץ דבר`);
}

/** שיבוץ של פקעות בלי תעודה (order:<id> או order:<id>:<part>) למשאית ביום. "" = הוצאה. מחזיר את המשאיות שפקע יצאה מהן */
async function assignJobs(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, day: string, keys: string[], deviceId: string): Promise<{ deviceId: string; day: string }[]> {
  const s = await server();
  await assertStockKeysAssignable(sql, plantId, keys, deviceId);
  const left: { deviceId: string; day: string }[] = [];
  // the orders and their current plan rows in two reads before the loop (audit 2026-12, PR-6); the writes stay one per job. A key is
  // read once even if it repeats: each write of the loop touches only its own (order, part) row, so the rows read here stay current
  type Cur = { order_id: string; part: number; device_id: string | null; day: string; wo_ids: string[]; ship_location_id: string | null; ship_address: string; delivery_method: string | null };
  const orderIds = [...new Set(keys.flatMap((key) => s.readPartKey(key)?.orderId ?? []))];
  const known = new Set(orderIds.length ? (await sql<{ id: string }>`select id from orders where plant_id = ${plantId} and id = any(${orderIds}::text[])`).map((o) => o.id) : []);
  const plans = new Map(
    (orderIds.length
      ? await sql<Cur>`select order_id, part, device_id, day::text as day, wo_ids, ship_location_id, ship_address, delivery_method from truck_planned_jobs where plant_id = ${plantId} and order_id = any(${orderIds}::text[])`
      : []
    ).map((r) => [`${r.order_id}:${Number(r.part)}`, r]),
  );
  const done = new Set<string>();
  for (const key of keys) {
    const k = s.readPartKey(key);
    if (!k) continue;
    if (!known.has(k.orderId)) continue;
    const at = `${k.orderId}:${k.part}`;
    // the same key twice in one call: the second saw the first's write before; now it would see the stale row, so it is skipped
    // (the first already did the same write)
    if (done.has(at)) continue;
    done.add(at);
    const cur = plans.get(at);
    if (cur?.device_id && (cur.device_id !== deviceId || cur.day !== day)) left.push({ deviceId: cur.device_id, day: cur.day });
    if (deviceId) {
      await sql`
        insert into truck_planned_jobs (plant_id, day, order_id, device_id, part) values (${plantId}, ${day}::date, ${k.orderId}, ${deviceId}, ${k.part})
        on conflict (plant_id, order_id, part) do update set day = excluded.day, device_id = excluded.device_id
      `;
    } else if (cur && ((cur.wo_ids ?? []).length || cur.ship_location_id || cur.ship_address || cur.delivery_method)) {
      // הפיצול והמקום נשמרים, רק בלי משאית
      await sql`update truck_planned_jobs set device_id = null where plant_id = ${plantId} and order_id = ${k.orderId} and part = ${k.part}`;
    } else if (cur) {
      await sql`delete from truck_planned_jobs where plant_id = ${plantId} and order_id = ${k.orderId} and part = ${k.part}`;
    }
  }
  if (deviceId) await staleFor(sql, plantId, day, deviceId);
  return left;
}

/**
 * פיצול לפי משטח (בעלים 17.11: "ניתן לפצל משלוח או לאחד ... אספקה למקום שונה - לפי משטח"): המשטחים שנבחרו עוברים לחלק חדש,
 * שאפשר לשבץ למשאית, ליום ולמקום משלו. חייב להישאר לפחות משטח אחד בחלק שממנו מפצלים.
 */
/** בדיקת הקלט — משותפת למסך ולבוט */
export const splitJobInput = (input: unknown) => {
    const o = obj(input);
    return { day: ymd(o.day), orderId: str(o.orderId, 80), woIds: ids(o.woIds, 200), reason: str(o.reason, 200) };
  };

/** הפעולה עצמה — אותה פעולה מהמסך (splitJob) ומהבוט (/api/bot) */
export const splitJobCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof splitJobInput>): Promise<{ part: number }> => {
  const sql = await getSql();
  const s = await server();
  const job = (await s.waitingJobs(sql, member.plantId)).find((j) => j.orderId === data.orderId);
  if (!job) throw new MesError("לפקע הזו אין משטחים בממתין למשלוח");
  const known = new Set(job.pallets.map((p) => p.woId));
  if (!data.woIds.length || data.woIds.some((w) => !known.has(w))) throw new MesError("בוחרים משטחים של הפקע שבממתין למשלוח");
  // מאיזה חלק: החלק שבו נמצאים המשטחים
  const fromPart = [1, ...job.parts.map((p) => p.part)].find((p) => data.woIds.every((w) => s.palletsOfPart(job, p).some((x) => x.woId === w)));
  if (fromPart === undefined) throw new MesError("המשטחים שנבחרו נמצאים בחלקים שונים. מפצלים מחלק אחד בכל פעם");
  const rest = s.palletsOfPart(job, fromPart).filter((p) => !data.woIds.includes(p.woId));
  if (!rest.length) throw new MesError("צריך להשאיר לפחות משטח אחד. כדי להעביר את כולם — משבצים את הפקע כולה");
  const r = await reserve();
  return r.withReserveReview(() => withTransaction(async (tx) => {
    const part = Math.max(1, ...job.parts.map((p) => p.part)) + 1;
    const src = job.parts.find((p) => p.part === fromPart);
    await (await logixServer()).guardLockedChange(tx, member, "splitJob", [{ day: src?.day ?? data.day, deviceId: src?.deviceId }], data.reason);
    if (src && src.woIds.length) {
      await tx`update truck_planned_jobs set wo_ids = ${JSON.stringify(rest.map((p) => p.woId))}::jsonb where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = ${fromPart}`;
    }
    await tx`
      insert into truck_planned_jobs (plant_id, day, order_id, device_id, part, wo_ids)
      values (${member.plantId}, ${data.day}::date, ${data.orderId}, null, ${part}, ${JSON.stringify(data.woIds)}::jsonb)
    `;
    if (src?.deviceId) await staleFor(tx, member.plantId, src.day, src.deviceId);
    await r.claimPallets(tx, member.plantId, { kind: "part", orderId: data.orderId }, member.displayName);
    await (await deliveryActionsServer()).logUserAction(tx, member, "splitJob", data);
    return { part };
  }));
});

export const splitJob = createServerFn({ method: "POST" })
  .validator(splitJobInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ part: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return splitJobCore(member, data);
    });
  });

/** איחוד: כל המשטחים של הפקע חוזרים לחלק אחד (עם המשאית והמקום של החלק הראשון) */
/** בדיקת הקלט — משותפת למסך ולבוט */
export const mergeJobInput = (input: unknown) => ({ orderId: str(obj(input).orderId, 80), reason: str(obj(input).reason, 200) });

/** הפעולה עצמה — אותה פעולה מהמסך (mergeJob) ומהבוט (/api/bot) */
export const mergeJobCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof mergeJobInput>): Promise<boolean> => {
  const sql = await getSql();
  // בדיקת הסידור הנעול והכתיבה באותה טרנזקציה (guardLockedChange נועל את שורות הסידור)
  const { gone, first } = await withTransaction(async (tx) => {
    const parts = await tx<{ device_id: string | null; day: string }>`select device_id, day::text as day from truck_planned_jobs where plant_id = ${member.plantId} and order_id = ${data.orderId} for update`;
    await (await logixServer()).guardLockedChange(tx, member, "mergeJob", parts.map((p) => ({ day: p.day, deviceId: p.device_id })), data.reason);
    const gone = await tx<{ device_id: string | null; day: string }>`
      delete from truck_planned_jobs where plant_id = ${member.plantId} and order_id = ${data.orderId} and part > 1 returning device_id, day::text as day
    `;
    const first = await tx<{ device_id: string | null; day: string }>`
      update truck_planned_jobs set wo_ids = '[]'::jsonb where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = 1 returning device_id, day::text as day
    `;
    return { gone, first };
  });
  const s = await planServer();
  for (const g of gone) if (g.device_id) await s.afterNoteRemoved(sql, member.plantId, g.device_id, g.day);
  for (const f of first) await staleFor(sql, member.plantId, f.day, f.device_id);
  // איחוד רק משחרר ומחזיר לחלק 1. הפעולה הישנה לא בטרנזקציה, ולכן כפילות כאן לא מבטלת אותה: נרשמת בתור בלבד
  const r = await reserve();
  await r.claimPalletsAfter(sql, member.plantId, { kind: "part", orderId: data.orderId }, member.displayName);
  await (await deliveryActionsServer()).logUserAction(sql, member, "mergeJob", data);
  return true;
});

export const mergeJob = createServerFn({ method: "POST" })
  .validator(mergeJobInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return mergeJobCore(member, data);
    });
  });

/**
 * DISPATCH-V2 (the owner 1.12, דרך ה־CTO): כמות מתוכננת לחלק משובץ — N משטחים (ברירת מחדל) או N יחידות, אף פעם לא מספרי משטחים.
 * המשטחים נקבעים בסריקת ההעמסה, וכל משטח של הפקע נספר (rules/plan-vs-scan.ts). כמות נשמרת = הבחירה הישנה של משטחים (wo_ids) מתבטלת,
 * והשריון לפי משטח משתחרר (pallet-claims: quantity). pallets ו־qty ריקים = חזרה למשמעות הישנה ("כל מה שבממתין").
 * בדיקת הסידור הנעול והכתיבה באותה טרנזקציה, כמו כל כתיבה שמשנה סידור.
 */
export const setPlanQtyInput = (input: unknown) => {
  const o = obj(input);
  const part = Number(o.part ?? 1);
  return { orderId: str(o.orderId, 80), part: Number.isInteger(part) && part >= 1 && part <= 50 ? part : 0, pallets: o.pallets ?? null, qty: o.qty ?? null, reason: str(o.reason, 200) };
};

export type PlanQtyResult = { orderId: string; part: number; planPallets: number | null; planQty: number | null };

export const setPlanQtyCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof setPlanQtyInput>): Promise<PlanQtyResult> => {
  const { readPlanQty } = await import("@/lib/mes/rules/plan-vs-scan");
  if (!data.orderId || !data.part) throw new MesError("חסרים פקע וחלק");
  const plan = readPlanQty(data.pallets, data.qty);
  if ("error" in plan) throw new MesError(plan.error);
  const r = await reserve();
  return r.withReserveReview(() => withTransaction(async (tx) => {
    const cur = (await tx<{ day: string; device_id: string | null; wo_ids: string[]; plan_pallets: number | null; plan_qty: number | null }>`
      select day::text as day, device_id, wo_ids, plan_pallets, plan_qty from truck_planned_jobs
      where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = ${data.part} for update
    `)[0];
    if (!cur) throw new MesError("הפקע לא משובצת: משבצים אותה למשאית ואז קובעים כמה");
    await (await logixServer()).guardLockedChange(tx, member, "setPlanQty", [{ day: cur.day, deviceId: cur.device_id }], data.reason);
    const qtyPlan = plan.planPallets !== null || plan.planQty !== null;
    await tx`
      update truck_planned_jobs set plan_pallets = ${plan.planPallets}, plan_qty = ${plan.planQty},
        wo_ids = case when ${qtyPlan} then '[]'::jsonb else wo_ids end
      where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = ${data.part}
    `;
    await staleFor(tx, member.plantId, cur.day, cur.device_id);
    await r.claimPallets(tx, member.plantId, { kind: "part", orderId: data.orderId }, member.displayName);
    const before = { planPallets: cur.plan_pallets === null ? null : Number(cur.plan_pallets), planQty: cur.plan_qty === null ? null : Number(cur.plan_qty), woIds: cur.wo_ids ?? [] };
    await (await deliveryActionsServer()).logUserAction(tx, member, "setPlanQty", data, [], { strict: true, before, after: plan, ...(data.reason ? { reason: data.reason } : {}) });
    return { orderId: data.orderId, part: data.part, ...plan };
  }));
});

export const setPlanQty = createServerFn({ method: "POST" })
  .validator(setPlanQtyInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PlanQtyResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setPlanQtyCore(member, data);
    });
  });

/**
 * אופן האספקה של חלק בתוכנית (תכנון "הזמנה אחת, שני יעדים", החלטה 1; מיגרציה 0335): איסוף עצמי או משלוח, וריק (null) = של ההזמנה.
 * חלק שעובר לאיסוף יוצא מהמשאית מיד (device_id ריק): הוא לא תופס מקום, ומחכה למחסן במסירה באיסוף. חלק אחר של אותה הזמנה נשאר במשאית.
 * חלק 1 בלי שורה נוצר לצורך זה (היום, בלי משאית). הבדיקה של הסידור הנעול והכתיבה באותה טרנזקציה.
 */
export const setPartMethodInput = (input: unknown) => {
  const o = obj(input);
  const part = Number(o.part ?? 1);
  const m = o.method === "pickup" || o.method === "delivery" ? o.method : null;
  return { orderId: str(o.orderId, 80), part: Number.isInteger(part) && part >= 1 && part <= 50 ? part : 0, method: m as "pickup" | "delivery" | null, reason: str(o.reason, 200) };
};
export type PartMethodResult = { orderId: string; part: number; method: "pickup" | "delivery" | null; resolved: "pickup" | "delivery" };

export const setPartMethodCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof setPartMethodInput>): Promise<PartMethodResult> => {
  if (!data.orderId || !data.part) throw new MesError("חסרים פקע וחלק");
  const { partMethodOf } = await import("@/lib/mes/rules/delivery-method");
  const r = await reserve();
  return r.withReserveReview(() => withTransaction(async (tx) => {
    const order = (await tx<{ delivery_method: string }>`select delivery_method from orders where plant_id = ${member.plantId} and id = ${data.orderId}`)[0];
    if (!order) throw new MesError("הפקע לא נמצאה");
    let cur = (await tx<{ day: string; device_id: string | null; delivery_method: string | null }>`
      select day::text as day, device_id, delivery_method from truck_planned_jobs where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = ${data.part} for update
    `)[0];
    if (!cur) {
      if (data.part !== 1) throw new MesError("החלק לא קיים: מפצלים קודם, ואז קובעים לחלק איסוף");
      await tx`insert into truck_planned_jobs (plant_id, day, order_id, device_id, part) values (${member.plantId}, ${israelYmd()}::date, ${data.orderId}, null, 1) on conflict do nothing`;
      cur = { day: israelYmd(), device_id: null, delivery_method: null };
    }
    const resolved = partMethodOf(data.method, order.delivery_method);
    if (cur.device_id) await (await logixServer()).guardLockedChange(tx, member, "setPartMethod", [{ day: cur.day, deviceId: cur.device_id }], data.reason);
    // איסוף = בלי משאית. משלוח = נשאר כמו שהוא (אם היה במשאית, נשאר בה)
    const offTruck = resolved === "pickup" && Boolean(cur.device_id);
    await tx`
      update truck_planned_jobs set delivery_method = ${data.method}, device_id = case when ${offTruck} then null else device_id end
      where plant_id = ${member.plantId} and order_id = ${data.orderId} and part = ${data.part}
    `;
    if (offTruck) await staleFor(tx, member.plantId, cur.day, cur.device_id);
    await r.claimPallets(tx, member.plantId, { kind: "part", orderId: data.orderId }, member.displayName);
    await (await deliveryActionsServer()).logUserAction(tx, member, "setPartMethod", data, [], { strict: true, before: { method: cur.delivery_method, deviceId: cur.device_id }, after: { method: data.method, resolved }, ...(data.reason ? { reason: data.reason } : {}) });
    return { orderId: data.orderId, part: data.part, method: data.method, resolved };
  }));
});

export const setPartMethod = createServerFn({ method: "POST" })
  .validator(setPartMethodInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PartMethodResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setPartMethodCore(member, data);
    });
  });

/** gate: the unloading gate pin of the place (0335), null = none */
export type CustomerPlace = { id: string; label: string; address: string; hours: string; gate: { lat: number; lng: number; label: string } | null };

/** מקומות האספקה בכרטיס הלקוח, לבחירה בלוח */
export const customerPlaces = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ customer: str(obj(input).customer, 200) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CustomerPlace[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const rows = await sql<{ id: string; label: string; address: string; hours: string; gate_lat: number | null; gate_lng: number | null; gate_label: string }>`
        select l.id, coalesce(l.label, '') as label, l.address, coalesce(l.hours, '') as hours, l.gate_lat, l.gate_lng, coalesce(l.gate_label, '') as gate_label
        from customer_ship_locations l join customers c on c.id = l.customer_id
        where c.plant_id = ${member.plantId} and c.name = ${data.customer} order by l.seq
      `;
      return rows.map((r) => ({ id: r.id, label: r.label, address: r.address, hours: r.hours, gate: r.gate_lat !== null && r.gate_lng !== null ? { lat: Number(r.gate_lat), lng: Number(r.gate_lng), label: r.gate_label } : null }));
    });
  });

/**
 * סיכת שער פריקה למקום אספקה של לקוח (תכנון "הזמנה אחת, שני יעדים", החלטה 4; מיגרציה 0335): איפה המשאית באמת פורקת, בנפרד מהכתובת
 * המודפסת ומהנקודה שלה. החישוב וה־Waze של התחנה הולכים לשער (truck-plan.server placeOf). lat/lng ריקים = מחיקת הסיכה. מנהל בלבד.
 */
export const setGatePinInput = (input: unknown) => {
  const o = obj(input);
  return { locationId: str(o.locationId, 80), lat: o.lat ?? null, lng: o.lng ?? null, label: str(o.label, 80) };
};
export const setGatePinCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof setGatePinInput>): Promise<{ id: string; gate: { lat: number; lng: number; label: string } | null }> => {
  const { cleanCoord } = await import("@/lib/mes/rules/place-search");
  const clear = data.lat === null && data.lng === null;
  const at = clear ? null : cleanCoord(data.lat, data.lng);
  if (!clear && !at) throw new MesError("מיקום השער לא בישראל: בוחרים מקום מהחיפוש");
  const sql = await getSql();
  const done = await sql<{ id: string }>`
    update customer_ship_locations set gate_lat = ${at?.lat ?? null}, gate_lng = ${at?.lng ?? null}, gate_label = ${at ? data.label : ""}
    where id = ${data.locationId} and plant_id = ${member.plantId} returning id
  `;
  if (!done[0]) throw new MesError("המקום לא נמצא");
  await (await deliveryActionsServer()).logUserAction(sql, member, "setGatePin", data, [], { after: at ? { ...at, label: data.label } : { cleared: true } });
  return { id: data.locationId, gate: at ? { ...at, label: data.label } : null };
});
export const setGatePin = createServerFn({ method: "POST" })
  .validator(setGatePinInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; gate: { lat: number; lng: number; label: string } | null }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setGatePinCore(member, data);
    });
  });

/**
 * מקום אספקה אחר לפקע (או לחלק שלה) לפני שיש תעודה, או לתעודה שכבר הונפקה. locationId מהכרטיס, או כתובת שהוקלדה; שניהם ריקים = חזרה לכתובת שבהזמנה.
 * בתעודה שהודפסה הכתובת על הנייר לא משתנה: נרשם ביומן שלה.
 */
/** בדיקת הקלט — משותפת למסך ולבוט */
export const setDeliveryPlaceInput = (input: unknown) => {
    const o = obj(input);
    return {
      day: ymd(o.day), key: str(o.key, 120), locationId: str(o.locationId, 80), address: str(o.address, 300), reason: str(o.reason, 200),
      // מקום חדש בשדות נפרדים (הבעלים 30.11): רחוב ומספר, עיר (חובה), איש קשר, טלפון והערה
      street: str(o.street, 200), city: str(o.city, 80), contact: str(o.contact, 120), phone: str(o.phone, 40), note: str(o.note, 300),
      // מקום שנבחר בחיפוש מקום (הבעלים 3.12): שם ומיקום. keep=false: לא נכנס לרשימת המקומות של הלקוח, רק למסמך
      label: str(o.label, 60), at: cleanCoord(o.lat, o.lng), keep: o.keep !== false,
    };
  };

/** הפעולה עצמה — אותה פעולה מהמסך (setDeliveryPlace) ומהבוט (/api/bot) */
export const setDeliveryPlaceCore = createServerOnlyFn(async (member: DeliveryActor, data: ReturnType<typeof setDeliveryPlaceInput>): Promise<boolean> => {
  const sql = await getSql();
  const s = await server();
  let address = data.address;
  let locationId = data.locationId;
  let at = data.at;
  const fields = !!(data.street.trim() || data.city.trim() || data.contact.trim() || data.phone.trim() || data.note.trim());
  const contact = { name: data.contact.replace(/\s+/g, " ").trim(), phone: data.phone.replace(/[^0-9+\-\s()]/g, "").trim(), note: data.note.replace(/\s+/g, " ").trim() };
  if (fields && !data.keep) {
    // "אל תשמור ברשימה" (חיפוש מקום): הכתובת רק במסמך הזה
    address = [data.street, data.city].map((v) => v.replace(/\s+/g, " ").trim()).filter(Boolean).join(", ");
  } else if (fields) {
    // המקום החדש נכנס למקומות המוכרים של הלקוח (בלי כפילות); כרטיס מלא — הכתובת נשמרת רק כאן
    const pk = s.readPartKey(data.key);
    const customer = pk
      ? (await sql<{ customer: string }>`select customer from orders where plant_id = ${member.plantId} and id = ${pk.orderId}`)[0]?.customer
      : (await sql<{ customer: string }>`select customer from deliveries where plant_id = ${member.plantId} and id = ${data.key}`)[0]?.customer;
    const { resolvePick } = await import("./address-pick");
    const made = await resolvePick(sql, member.plantId, customer ?? "", { street: data.street, city: data.city, contact: contact.name, phone: contact.phone, note: contact.note, label: data.label, ...(data.at ?? {}) });
    address = made.address;
    locationId = made.locationId;
    at = made.lat != null && made.lng != null ? { lat: made.lat, lng: made.lng } : null;
  }
  if (locationId) {
    const loc = (await sql<{ address: string }>`
      select l.address from customer_ship_locations l join customers c on c.id = l.customer_id where l.id = ${locationId} and c.plant_id = ${member.plantId}
    `)[0];
    if (!loc) throw new MesError("המקום לא נמצא בכרטיס הלקוח");
    address = loc.address;
  }
  const k = s.readPartKey(data.key);
  if (k) {
    const lx = await logixServer();
    // LOGIX-1: החלק ננעל, והבדיקה של הסידור הנעול והכתיבה בטרנזקציה אחת. שריון הצל והיומן אחריה, כמו קודם (claimPalletsAfter: כפילות לא מבטלת)
    await withTransaction(async (tx) => {
      const cur = (await tx<{ device_id: string | null; day: string }>`
        select device_id, day::text as day from truck_planned_jobs where plant_id = ${member.plantId} and order_id = ${k.orderId} and part = ${k.part} for update
      `)[0];
      // LOGIX שלב 4: מקום של עצירה בסידור שהנהג קיבל — סיבה / חסימה
      if (cur) await lx.guardLockedChange(tx, member, "setDeliveryPlace", [{ day: cur.day, deviceId: cur.device_id }], data.reason);
      await tx`
        insert into truck_planned_jobs (plant_id, day, order_id, device_id, part, ship_location_id, ship_address)
        values (${member.plantId}, ${data.day}::date, ${k.orderId}, null, ${k.part}, ${locationId || null}, ${locationId ? "" : address})
        on conflict (plant_id, order_id, part) do update set ship_location_id = excluded.ship_location_id, ship_address = excluded.ship_address
      `;
      if (cur) await staleFor(tx, member.plantId, cur.day, cur.device_id);
    });
    const r = await reserve();
    await r.claimPalletsAfter(sql, member.plantId, { kind: "part", orderId: k.orderId }, member.displayName);
    await (await deliveryActionsServer()).logUserAction(sql, member, "setDeliveryPlace", data);
    return true;
  }
  if (!address.trim()) throw new MesError("בוחרים מקום מהכרטיס או כותבים כתובת");
  const keepContact = fields && !!(contact.name || contact.phone || contact.note);
  const [lx, da] = await Promise.all([logixServer(), deliveryActionsServer()]);
  // LOGIX-1: בדיקת הסידור הנעול והכתיבה בטרנזקציה אחת
  return withTransaction(async (tx) => {
    const placed = await tx<{ device_id: string; day: string }>`select device_id, day::text as day from truck_assignments where plant_id = ${member.plantId} and delivery_id = ${data.key} and day >= ${israelYmd()}::date`;
    await lx.guardLockedChange(tx, member, "setDeliveryPlace", placed.map((t) => ({ day: t.day, deviceId: t.device_id })), data.reason);
    const doc = (await tx<{ id: string; ship_address: string }>`
      -- הבעלים 13.12 (P00015/26, "כרמיאל, מסמך מצרים"): מקום בסידור הוא יעד המשאית. הכתובת המודפסת נשמרת ב־print_ship_to ולא משתנה
      update deliveries d set print_ship_to = coalesce(d.print_ship_to, nullif(d.ship_address, '')), ship_address = ${address}, ship_location_id = ${locationId || null}, ship_lat = ${at?.lat ?? null}, ship_lng = ${at?.lng ?? null}, ship_geo_quality = '',
        ship_contact = case when ${keepContact} then ${contact.name} else d.ship_contact end,
        ship_phone = case when ${keepContact} then ${contact.phone} else d.ship_phone end,
        ship_info = case when ${keepContact} then ${contact.note} else d.ship_info end
      where d.id = ${data.key} and d.plant_id = ${member.plantId} and d.status = 'issued' returning d.id, d.ship_address
    `)[0];
    if (!doc) throw new MesError("התעודה כבר לא ממתינה למשלוח");
    await tx`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${crypto.randomUUID()}, ${member.plantId}, ${doc.id}, 'note', ${`מקום האספקה שונה בסידור המשלוחים: ${address}. הכתובת בתעודה המודפסת לא השתנתה`.slice(0, 500)}, ${member.displayName})
    `;
    for (const t of placed) await staleFor(tx, member.plantId, t.day, t.device_id);
    await da.logUserAction(tx, member, "setDeliveryPlace", data);
    return true;
  });
});

export const setDeliveryPlace = createServerFn({ method: "POST" })
  .validator(setDeliveryPlaceInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return setDeliveryPlaceCore(member, data);
    });
  });
