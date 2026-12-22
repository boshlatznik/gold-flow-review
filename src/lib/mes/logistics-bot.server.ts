/**
 * בוט לוגיסטיקה — לקוח נוסף של מודול המשלוחים (בעלים 17.11; התוכנית: audit/driver-bot-plan.md; ההוראות לבוט: docs/logistics-bot.md).
 * הבוט פונה ל־/api/bot/<פעולה> עם "Authorization: Bearer gfl_…" (המפתח נוצר בניהול → משאית; נשמר רק ה־sha256).
 *   GET  whoami · day?date= · live?date= · missing?date= · summary?date= · orders?from=&to= · job?no= · customer?name=
 *   GET  hash/orders?from=&to=&group=orders|notes → { pending: id } · hash/answer?id= → { pending } או { data }
 *   POST feedback { kind: "daily" | "improvement", text }
 * אותן פונקציות כמו המסך (deliveries.server.ts), ואותו יומן פעולות (delivery_actions, actor = "בוט לוגיסטיקה").
 * כל תשובה JSON עם ok; שגיאה { ok: false, error } באנגלית. מגבלה: 60 פניות בדקה.
 * לעולם לא: מחירים, הנפקה וביטול תעודות, חתימות, "נמסרה" בלי חתימה, משתמשים, מחיקה.
 */
import { getSql, type Sql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { addDaysYmd, isValidYmd, israelYmd } from "@/lib/mes/rules/dates";
import { deliveriesChanges, deliveriesCustomer, deliveriesDay, deliveriesJob, deliveriesLive, deliveriesMissing, deliveriesOrders, deliveriesSummary } from "@/lib/mes/deliveries.server";
import { botActor, logDeliveryAction } from "@/lib/mes/delivery-actions.server";
import { MesError } from "@/lib/mes/api/core";
import { checkGroupSend, GROUP_SEND_SCOPE } from "@/lib/mes/rules/dispatch-group";
import { groupChatOfPlant, groupFeed, groupSendsLastHour, queueGroupSend } from "@/lib/mes/dispatch-group.server";

export const BOT_NAME = "בוט לוגיסטיקה";
const RATE_PER_MINUTE = 60;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

type Bot = { plantId: string; plantName: string; scopes: string[] };

async function botOf(sql: Sql, request: Request): Promise<Bot | null> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^gfl_[0-9a-f]{48}$/.test(token)) return null;
  const row = (
    await sql<{ plant_id: string; name: string; scopes: string[] }>`
      select b.plant_id, p.name, b.scopes from logistics_bot b join plants p on p.id = b.plant_id where b.key_hash = ${await hashToken(token)} and b.key_hash <> ''
    `
  )[0];
  if (!row) return null;
  await sql`update logistics_bot set seen_at = now() where plant_id = ${row.plant_id}`;
  return { plantId: row.plant_id, plantName: row.name, scopes: row.scopes ?? [] };
}

/** קלט לא תקין מהבוט: 400 עם ההסבר */
class BadInput extends Error {}
const dateOf = (url: URL, key = "date") => {
  const v = url.searchParams.get(key);
  if (v === null || v === "") return israelYmd();
  if (!isValidYmd(v)) throw new BadInput(`${key} must be a real date, YYYY-MM-DD`);
  return v;
};

/**
 * בלי כסף לבוט הלוגיסטיקה (QA 17.11: hash/answer החזיר net/total/sums): כל שדה של מחיר, סכום, חוב או מטבע יוצא מהתשובה, בכל עומק.
 */
const MONEY = /^(net|total|totals|sums?|price|prices|unitPrice|lineTotal|amount|amounts|debt|debts|balance|vat|currency|rate|discount|cost|paid|due_amount)$/i;
export function stripMoney(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(stripMoney);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (!MONEY.test(k)) out[k] = stripMoney(x);
    return out;
  }
  return v;
}

// ───────────── Hashavshevet (async) ─────────────

const botUser = (plantId: string) => `bot:${plantId}`;

async function hashAsk(bot: Bot, group: "orders" | "notes", from: string, to: string) {
  const { parseHashParams } = await import("@/lib/mes/rules/hash-query");
  const s = await import("@/lib/mes/hash-query.server");
  const params = parseHashParams("docs", { group, from, to, key: "" });
  const id = await s.enqueueHashQuery(bot.plantId, botUser(bot.plantId), params, { all: true });
  const seen = await s.hashAgentSeen(bot.plantId);
  return { ok: true, pending: id, agentLastSeen: seen?.at ? new Date(seen.at).toISOString() : "", hint: "poll GET hash/answer?id=… every 2-5 seconds, up to 2 minutes" };
}

async function hashAnswer(bot: Bot, id: string) {
  const s = await import("@/lib/mes/hash-query.server");
  const { shapeHashAnswer } = await import("@/lib/mes/rules/hash-query");
  const { answer, params } = await s.awaitHashAnswer(id, botUser(bot.plantId), 1_500);
  if (!answer) return { ok: true, pending: true };
  if (!answer.ok) return { status: params ? 502 : 404, ok: false, error: params ? `hashavshevet: ${answer.error}` : "unknown or expired request id, ask again" };
  if (!params) return { status: 404, ok: false, error: "unknown or expired request id, ask again" };
  return { ok: true, pending: false, data: stripMoney(shapeHashAnswer(params, answer.data, israelYmd())) };
}

// ───────────── handler ─────────────

/**
 * כתיבה (שלב 2): כל פעולה היא אותה פעולה שבמסך (…Core), עם אותה בדיקת קלט (…Input), ונרשמת ביומן כ"בוט לוגיסטיקה".
 * השמות לבוט: date במקום day, truck במקום deviceId.
 */
type Write = { scope: string; run: (bot: Bot, body: Record<string, unknown>) => Promise<unknown> };
const day = (b: Record<string, unknown>) => b.date ?? b.day;
const truck = (b: Record<string, unknown>) => b.truck ?? b.deviceId;
const clock = (v: unknown): number | null => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(v ?? ""));
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
};
async function api() {
  const [tp, dp, pl] = await Promise.all([import("@/lib/mes/api/truck-plan"), import("@/lib/mes/api/dispatch"), import("@/lib/mes/api/deliveries-plan")]);
  return { tp, dp, pl };
}
async function checksFor(bot: Bot, date: string, deviceId: string) {
  const { planChecks } = await import("@/lib/mes/deliveries.server");
  return (await planChecks(await getSql(), bot.plantId, date)).find((c) => c.deviceId === deviceId) ?? null;
}
const WRITES: Record<string, Write> = {
  assign: { scope: "plan", run: async (bot, b) => (await api()).dp.assignTrucksCore(botActor(bot.plantId), (await api()).dp.assignTrucksInput({ day: day(b), ids: b.ids, deviceId: truck(b) ?? "" })) },
  split: {
    scope: "plan",
    run: async (bot, b) => {
      const sql = await getSql();
      const nos = Array.isArray(b.pallets) ? b.pallets.map(String) : [];
      const woIds = (await sql<{ id: string }>`select id from work_orders where plant_id = ${bot.plantId} and wo_no = any(${nos}::text[])`).map((r) => r.id);
      if (woIds.length !== nos.length) throw new MesError("some pallet numbers were not found");
      const { dp } = await api();
      return dp.splitJobCore(botActor(bot.plantId), dp.splitJobInput({ day: day(b), orderId: b.orderId, woIds }));
    },
  },
  // מחסן סופרמרקט (§7.1): משיכה מהסופרמרקט, אותה פעולה ואותן בדיקות כמו במסך (createCalloffCore): FIFO, בלי חוסר, לא יותר ממה שפנוי
  calloff: {
    scope: "stock", // הרשאה נפרדת (מופעלת בידי המנהל במסך מחסן סופרמרקט), לא "plan"
    run: async (bot, b) => {
      const server = await import("@/lib/mes/stock-calloff.server");
      const input = server.calloffInput(b);
      const actor = botActor(bot.plantId);
      const made = await server.createCalloffCore(actor, { ...input, source: "bot" });
      // בקשה חוזרת (אותו idempotency_key, או אותה משיכה פתוחה מה־24 שעות האחרונות): מחזירים את הקיימת, בלי ליצור ובלי לרשום שוב
      if (!made.repeated) {
        const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
        await logUserAction(await getSql(), actor, "createCalloff", { ...input, ...made, by: "bot" }, [made.id]);
      }
      return made;
    },
  },
  merge: { scope: "plan", run: async (bot, b) => (await api()).dp.mergeJobCore(botActor(bot.plantId), (await api()).dp.mergeJobInput(b)) },
  place: { scope: "plan", run: async (bot, b) => (await api()).dp.setDeliveryPlaceCore(botActor(bot.plantId), (await api()).dp.setDeliveryPlaceInput({ day: day(b), key: b.key, locationId: b.placeId ?? b.locationId ?? "", address: b.address ?? "", reason: b.reason ?? "" })) },
  departure: { scope: "plan", run: async (bot, b) => (await api()).tp.setDepartureCore(botActor(bot.plantId), (await api()).tp.setDepartureInput({ day: day(b), deviceId: truck(b), minute: b.time === null ? null : clock(b.time) })) },
  trailer: { scope: "plan", run: async (bot, b) => (await api()).pl.setTrailerCore(botActor(bot.plantId), (await api()).pl.setTrailerInput({ day: day(b), deviceId: truck(b), on: b.on, reason: b.reason ?? "" })) },
  driver: { scope: "plan", run: async (bot, b) => (await api()).pl.setDriverNameCore(botActor(bot.plantId), (await api()).pl.setDriverNameInput({ day: day(b), deviceId: truck(b), name: b.name })) },
  compute: {
    scope: "plan",
    run: async (bot, b) => {
      const { tp } = await api();
      const d = tp.computeDayPlanInput({ day: day(b), deviceId: truck(b) });
      await tp.computeDayPlanCore(botActor(bot.plantId), d);
      return { check: await checksFor(bot, d.day, d.deviceId) };
    },
  },
  order: { scope: "plan", run: async (bot, b) => (await api()).tp.saveStopOrderCore(botActor(bot.plantId), (await api()).tp.saveStopOrderInput({ day: day(b), deviceId: truck(b), keys: b.keys })) },
  // LOGIX 0 (באגים 1, 5): אין לבוט "נמסרה" בלי חתימה ואין "הסחורה כאן, לשבץ מחדש" (replanHere). שתיהן רק לאדם, והליבות דוחות בוט
  // LOGIX 0ב (הבעלים 19.11): אין פעולת "approve" לבוט. אדם מאשר סידור. אל תחזירו אותה: גם approveDayPlanCore דוחה בוט
  "request-decision": { scope: "plan", run: async (bot, b) => (await api()).dp.decideRouteRequestCore(botActor(bot.plantId), (await api()).dp.decideRouteRequestInput(b)) },
  loaded: { scope: "load", run: async (bot, b) => (await api()).pl.setLoadedCore(botActor(bot.plantId), (await api()).pl.setLoadedInput({ day: day(b), deviceId: truck(b), pallets: b.pallets, stopKey: b.stopKey ?? "", loaded: b.loaded })) },
  "stop-note": { scope: "notes", run: async (bot, b) => (await api()).pl.setStopNoteCore(botActor(bot.plantId), (await api()).pl.setStopNoteInput({ day: day(b), deviceId: truck(b), key: b.key, text: b.text })) },
  card: { scope: "cards", run: async (bot, b) => (await api()).pl.setCardFieldsCore(botActor(bot.plantId), (await api()).pl.setCardFieldsInput({ locationId: b.placeId ?? b.locationId, fields: b.fields, reason: b.reason })) },
  "card-place": { scope: "cards", run: async (bot, b) => (await api()).pl.addCardPlaceCore(botActor(bot.plantId), (await api()).pl.addCardPlaceInput(b)) },
  "agent-phone": { scope: "cards", run: async (bot, b) => (await api()).pl.setAgentPhoneCore(botActor(bot.plantId), (await api()).pl.setAgentPhoneInput(b)) },
  vehicle: { scope: "plan", run: async (bot, b) => (await api()).pl.saveVehicleCore(botActor(bot.plantId), (await api()).pl.saveVehicleInput({ ...b, id: b.truck ?? b.id, defaultPhoneId: b.usualPhoneId ?? b.defaultPhoneId })) },
  "vehicle-active": { scope: "plan", run: async (bot, b) => (await api()).pl.setDeviceActiveCore(botActor(bot.plantId), (await api()).pl.setDeviceActiveInput({ id: b.truck ?? b.id, active: b.active, reason: b.reason ?? "" })) },
  "vehicle-phone": { scope: "plan", run: async (bot, b) => (await api()).pl.setVehiclePhoneCore(botActor(bot.plantId), (await api()).pl.setVehiclePhoneInput({ day: day(b), deviceId: truck(b), phoneId: b.phoneId ?? "", reason: b.reason ?? "" })) },
  // שליחה חוזרת של תעודה אחת לחשבשבת (תיקון חירום 23.11, D): scope משלה, שהבעלים נותן. בלי שליחה בכמות; הסוכן בודק קיום בחשבשבת לפני השליחה
  "hash/resend": {
    scope: "hash:write",
    run: async (bot, b) => {
      const { resendNoteCore } = await import("@/lib/mes/hash-resend.server");
      const { resendInput } = await import("@/lib/mes/rules/hash-resend");
      return resendNoteCore(botActor(bot.plantId), resendInput(b));
    },
  },
  // התאמה לפי מספר (CTO 24.11, 13:17; M00008): תעודות בלי מזהה מסמך מול חשבשבת, לפי מספר + חשבון. בלי apply — ריצה יבשה, דוח בלבד;
  // apply: [מספרי תעודות] — רק מה שנמצא גם עכשיו נכתב כ"נקלטה" (בלי שליחה). קריאה בלבד מחשבשבת, דרך סוכן הדוחות
  "hash/reconcile": {
    scope: "hash:write",
    run: async (bot, b) => {
      const { hashDocsSource, reconcileByNumber, reconcileInput } = await import("@/lib/mes/hash-number-reconcile.server");
      return reconcileByNumber(bot.plantId, { ...reconcileInput(b), source: hashDocsSource(bot.plantId, botUser(bot.plantId)), by: `${BOT_NAME} (התאמה לפי מספר)` });
    },
  },
  complaint: { scope: "complaints", run: async (bot, b) => (await api()).pl.addComplaintCore(botActor(bot.plantId), (await api()).pl.addComplaintInput({ ...b, day: day(b) })) },
};

/**
 * LOGIX שלב 2 (מודול logix_ops, כבוי כברירת מחדל): הצעות וחריגים. scope משלהם (propose, exceptions), שהבעלים נותן בניהול → משאית.
 * הבוט רק מציע: אין כאן ולא יהיה "decide" / "approve" / "promise" ישיר. גם decideProposalCore ו־setPromisedCore דוחים בוט
 */
type LogixAction = { method: "GET" | "POST"; scope: "propose" | "exceptions"; run: (bot: Bot, body: Record<string, unknown>, url: URL) => Promise<unknown> };
async function orderIdOf(bot: Bot, b: Record<string, unknown>): Promise<unknown> {
  if (b.orderId || !b.job) return b.orderId;
  const sql = await getSql();
  const r = (await sql<{ id: string }>`select id from orders where plant_id = ${bot.plantId} and job_no = ${String(b.job).trim().slice(0, 40)} limit 2`);
  if (r.length !== 1) throw new MesError(r.length ? "more than one order with this job number, send orderId" : "job not found");
  return r[0]!.id;
}
const LOGIX_ACTIONS: Record<string, LogixAction> = {
  propose: {
    method: "POST",
    scope: "propose",
    run: async (bot, b) => {
      const ops = await import("@/lib/mes/logix-ops.server");
      return ops.proposeCore(botActor(bot.plantId), ops.proposeInput({ ...b, orderId: await orderIdOf(bot, b), date: b.date ?? b.day }));
    },
  },
  proposals: {
    method: "GET",
    scope: "propose",
    run: async (bot, _b, url) => {
      const ops = await import("@/lib/mes/logix-ops.server");
      return { proposals: await ops.listProposals(await getSql(), bot.plantId, url.searchParams.get("decided") !== "1") };
    },
  },
  exceptions: {
    method: "GET",
    scope: "exceptions",
    run: async (bot, _b, url) => {
      const ops = await import("@/lib/mes/logix-ops.server");
      const sql = await getSql();
      await ops.scanExceptions(sql, bot.plantId);
      return { exceptions: await ops.listExceptions(sql, bot.plantId, url.searchParams.get("acked") === "1") };
    },
  },
  "exceptions/ack": {
    method: "POST",
    scope: "exceptions",
    run: async (bot, b) => {
      const ops = await import("@/lib/mes/logix-ops.server");
      return { acked: await ops.ackExceptionCore(botActor(bot.plantId), ops.ackInput(b)) };
    },
  },
};

const READS = new Set(["group", "actions", "changes", "whoami", "day", "live", "missing", "summary", "orders", "job", "customer", "hash/orders", "hash/answer", "hash/status"]);

export async function handleLogisticsBot(request: Request, action: string): Promise<Response> {
  const sql = await getSql();
  const bot = await botOf(sql, request);
  if (!bot) return json({ ok: false, error: "unauthorized: missing or revoked key" }, 401);
  const url = new URL(request.url);
  const method = request.method.toUpperCase();
  let body: Record<string, unknown> = {};
  if (method === "POST") {
    try {
      body = ((await request.json()) ?? {}) as Record<string, unknown>;
    } catch {
      body = {};
    }
  }
  const input = method === "POST" ? { ...body, text: typeof body.text === "string" ? body.text.slice(0, 300) : undefined } : Object.fromEntries(url.searchParams);
  const log = (status: number, error = "", ids: string[] = []) =>
    logDeliveryAction(sql, { plantId: bot.plantId, actorKind: "bot", actorName: BOT_NAME, action, method, input, status, error, ids });
  const recent = Number((await sql<{ n: number }>`select count(*)::int as n from delivery_actions where plant_id = ${bot.plantId} and actor_kind = 'bot' and at > now() - interval '1 minute'`)[0]?.n ?? 0);
  if (recent >= RATE_PER_MINUTE) {
    await log(429, "rate limit");
    return json({ ok: false, error: `rate limit: at most ${RATE_PER_MINUTE} requests a minute` }, 429);
  }
  const reply = async (status: number, payload: unknown, ids: string[] = []) => {
    const err = status >= 400 && payload && typeof payload === "object" && "error" in payload ? String((payload as { error: unknown }).error) : "";
    await log(status, err, ids);
    return json(payload, status);
  };
  try {
    if (READS.has(action)) {
      if (method !== "GET") return reply(405, { ok: false, error: "use GET" });
      if (!bot.scopes.includes("read")) return reply(403, { ok: false, error: "this key has no read scope" });
      if (action === "whoami") return reply(200, { ok: true, plant: bot.plantName, name: BOT_NAME, scopes: bot.scopes, now: new Date().toISOString(), today: israelYmd(), timezone: "Asia/Jerusalem", phase: 3 });
      if (action === "day") return reply(200, await deliveriesDay(sql, bot, dateOf(url)));
      // the deliveries WhatsApp group (the owner 15.12): what was written there since the cursor; configured false until the owner picks a group
      if (action === "group") return reply(200, { ok: true, ...(await groupFeed(sql, bot.plantId, url.searchParams.get("since") ?? "")) });
      if (action === "changes") return reply(200, { ok: true, ...(await deliveriesChanges(sql, bot, url.searchParams.get("since") ?? "")) });
      if (action === "live") return reply(200, await deliveriesLive(sql, bot, dateOf(url)));
      if (action === "missing") return reply(200, await deliveriesMissing(sql, bot, dateOf(url)));
      if (action === "summary") return reply(200, await deliveriesSummary(sql, bot, dateOf(url)));
      if (action === "orders") {
        const from = dateOf(url, "from");
        const to = isValidYmd(url.searchParams.get("to")) ? url.searchParams.get("to")! : addDaysYmd(from, 7);
        if (to < from || addDaysYmd(from, 62) < to) return reply(400, { ok: false, error: "to must be on or after from, at most 62 days" });
        return reply(200, await deliveriesOrders(sql, bot, from, to));
      }
      if (action === "job") {
        const no = (url.searchParams.get("no") ?? "").trim().slice(0, 40);
        if (!no) return reply(404, { ok: false, error: "send no=<job number>" });
        const r = await deliveriesJob(sql, bot, no);
        return r ? reply(200, r) : reply(404, { ok: false, error: "job not found" });
      }
      if (action === "customer") {
        const name = (url.searchParams.get("name") ?? "").trim().slice(0, 200);
        if (!name) return reply(404, { ok: false, error: "send name=<exact customer name or Hashavshevet number>" });
        const r = await deliveriesCustomer(sql, bot, name);
        return r ? reply(200, r) : reply(404, { ok: false, error: "customer not found (use the exact name from day/orders, or the Hashavshevet customer number)" });
      }
      if (action === "hash/orders") {
        const from = dateOf(url, "from");
        const to = isValidYmd(url.searchParams.get("to")) ? url.searchParams.get("to")! : from;
        const group = url.searchParams.get("group") === "notes" ? "notes" : "orders";
        if (to < from || addDaysYmd(from, 62) < to) return reply(400, { ok: false, error: "to must be on or after from, at most 62 days" });
        return reply(200, await hashAsk(bot, group, from, to));
      }
      // מצב הקליטה של התעודות אצלנו (תיקון חירום 23.11): מה עוצר כל תעודה לפני השליחה, ומה יומן Masofon2 אמר כשהקליטה נכשלה.
      // ?no=M00100 לתעודה אחת, או ?state=waiting|failed|sent|imported (ברירת מחדל: מה שלא נקלט: ממתינות ונכשלות), עד 100. בלי מחירים ובלי שורות
      if (action === "hash/status") {
        const no = (url.searchParams.get("no") ?? "").trim().slice(0, 40);
        const state = (url.searchParams.get("state") ?? "").trim();
        if (state && !["waiting", "failed", "sent", "imported"].includes(state)) return reply(400, { ok: false, error: "state must be waiting, failed, sent or imported" });
        const rows = await sql<{ id: string; doc_no: string; customer: string; status: string; hash_status: string; hash_sent_at: string | null; hash_guard: string; hash_error: string; hash_check: string; hash_doc_id: number | null }>`
          select id, doc_no, customer, status, hash_status, hash_sent_at::text as hash_sent_at, hash_guard, hash_error, hash_check, hash_doc_id
          from deliveries
          where plant_id = ${bot.plantId} and kind = 'note' and status in ('issued', 'shipped')
            and (${no} <> '' and doc_no = ${no}
              or ${no} = '' and (
                   ${state} = 'waiting' and hash_sent_at is null
                or ${state} = 'failed' and hash_status = 'failed'
                or ${state} = 'sent' and hash_status = 'sent'
                or ${state} = 'imported' and hash_status = 'imported'
                or ${state} = '' and hash_status <> 'imported' and (hash_sent_at is null or hash_status = 'failed')))
          order by doc_date, doc_no limit 100
        `;
        const out = rows.map((r) => ({
          id: r.id,
          docNo: r.doc_no,
          customer: r.customer,
          state: r.hash_status === "imported" ? "imported" : r.hash_status === "failed" ? "failed" : r.hash_sent_at ? "sent" : "waiting",
          sentAt: r.hash_sent_at ?? "",
          hashDocId: r.hash_doc_id,
          /** מה עוצר אותה לפני השליחה (שורה בלי מק״ט, תיאור ארוך, כרטיס פריט שממתין...) */
          guard: r.hash_guard,
          /** למה נכשלה, כולל יומן Masofon2 כשהסוכן שלח אותו */
          error: r.hash_error,
          check: r.hash_check,
        }));
        return reply(200, { ok: true, notes: out });
      }
      if (action === "hash/answer") {
        const id = (url.searchParams.get("id") ?? "").slice(0, 80);
        if (!id) return reply(400, { ok: false, error: "send id from hash/orders" });
        const r = (await hashAnswer(bot, id)) as { status?: number } & Record<string, unknown>;
        const { status, ...rest } = r;
        return reply(status ?? 200, rest);
      }
      if (action === "actions") {
        // יומן הפעולות של היום (אותו יומן שבמסך), בלי הקריאות של הבוט עצמו אלא אם reads=1
        const { listDeliveryActions } = await import("@/lib/mes/delivery-actions.server");
        const actor = url.searchParams.get("actor");
        return reply(200, { ok: true, actions: await listDeliveryActions(sql, bot.plantId, dateOf(url), actor === "user" || actor === "bot" ? actor : "all", url.searchParams.get("reads") !== "1") });
      }
    }
    if (action === "feedback") {
      if (method !== "POST") return reply(405, { ok: false, error: "use POST" });
      if (!bot.scopes.includes("feedback")) return reply(403, { ok: false, error: "this key has no feedback scope" });
      const kind = body.kind === "daily" ? "daily" : body.kind === "improvement" ? "improvement" : "";
      const text = typeof body.text === "string" ? body.text.trim().slice(0, 8000) : "";
      if (!kind || !text) return reply(400, { ok: false, error: "send { kind: 'daily' | 'improvement', text }" });
      const id = crypto.randomUUID();
      await sql`insert into bot_feedback (id, plant_id, kind, text) values (${id}, ${bot.plantId}, ${kind}, ${text})`;
      // חוות דעת לשיפור — גם משימה לבעלים מיד (בעלים 17.11), עד שהמשימה הלילית קוראת אותן
      if (kind === "improvement") {
        const task = crypto.randomUUID();
        const title = `חוות דעת לשיפור מהבוט: ${(text.split("\n")[0] ?? "").slice(0, 80)}`;
        await sql`
          insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, kind)
          values (${task}, ${bot.plantId}, ${title}, ${text}, 'todo', 'normal', 'owner', ${israelYmd()}::date, 'bot_review')
        `;
        await sql`update bot_feedback set task_id = ${task} where id = ${id}`;
      }
      return reply(200, { ok: true, id }, [id]);
    }
    // a post in the deliveries group (the owner 15.12, "כן, קריאה + תשובה בקבוצה"): scope group:send, given by the owner; group hours and an
    // hourly limit. Queued for the plant's WhatsApp; GET group shows it in sends (waiting / sent / failed) and then among the messages
    if (action === "group-send") {
      if (method !== "POST") return reply(405, { ok: false, error: "use POST" });
      if (!bot.scopes.includes(GROUP_SEND_SCOPE)) return reply(403, { ok: false, error: `this key has no '${GROUP_SEND_SCOPE}' scope: the owner turns it on in the site (ניהול → משאית → בוט לוגיסטיקה)` });
      const chat = await groupChatOfPlant(sql, bot.plantId);
      if (!chat) return reply(400, { ok: false, error: "no deliveries group is set: the owner picks it in the site (ניהול → משאית → בוט לוגיסטיקה)" });
      const now = new Date();
      const check = checkGroupSend(body.text, await groupSendsLastHour(sql, bot.plantId, now), now);
      if (!check.ok) return reply(400, { ok: false, error: check.error });
      const id = await queueGroupSend(sql, bot.plantId, chat, check.text, now);
      return reply(200, { ok: true, id, status: "waiting" }, [id]);
    }
    const lx = LOGIX_ACTIONS[action];
    if (lx) {
      if (method !== lx.method) return reply(405, { ok: false, error: `use ${lx.method}` });
      if (!bot.scopes.includes(lx.scope)) return reply(403, { ok: false, error: `this key has no '${lx.scope}' scope` });
      const ops = await import("@/lib/mes/logix-ops.server");
      if (!(await ops.logixOn(sql, bot.plantId))) return reply(403, { ok: false, error: "LOGIX module is off for this plant" });
      try {
        return reply(200, { ok: true, ...((await lx.run(bot, body, url)) as object) });
      } catch (e) {
        if (e instanceof MesError) return reply(400, { ok: false, error: e.message });
        throw e;
      }
    }
    const w = WRITES[action];
    if (w) {
      if (method !== "POST") return reply(405, { ok: false, error: "use POST" });
      if (!bot.scopes.includes(w.scope)) return reply(403, { ok: false, error: `this key has no '${w.scope}' scope` });
      const sent = body.date ?? body.day;
      if (sent !== undefined && sent !== null && sent !== "" && !isValidYmd(String(sent))) return reply(400, { ok: false, error: "date must be a real date, YYYY-MM-DD" });
      try {
        const data = await w.run(bot, body);
        return reply(200, { ok: true, ...(data && typeof data === "object" ? (data as object) : { result: data }) });
      } catch (e) {
        if (e instanceof MesError) return reply(400, { ok: false, error: e.message });
        throw e;
      }
    }
    return reply(404, { ok: false, error: `unknown action '${action}'` });
  } catch (e) {
    if (e instanceof BadInput) return reply(400, { ok: false, error: e.message });
    console.error("[logistics-bot]", e);
    return reply(500, { ok: false, error: "server error, try again in a minute" });
  }
}
