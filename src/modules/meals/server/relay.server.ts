/**
 * הקצה של ה־worker של הוואטסאפ (מפרט האוטומציה 4.3, חלופה א): תהליך קטן ליד סשן WhatsApp Web של מספר הבוטים,
 * שפונה החוצה לכאן, לוקח משימות, מריץ אותן ומחזיר תוצאה. אין פורט נכנס, ואין החלטות אצלו.
 *   GET  /api/meals-relay/jobs?max=5        → משימות (read / send_text / send_file), כל אחת עם dryRun, ו־verify כשזו לקיחה חוזרת
 *   POST /api/meals-relay/result             → { id, ok, waMessageId?, error?, messages? } — אחרי קריאה: wantMedia, ההודעות שצריך להעלות להן תמונה
 *   POST /api/meals-relay/media?job=&msg=    → גוף: התמונה עצמה (JPEG / PNG), בגודל מלא
 *   GET  /api/meals-relay/file?job=          → הקובץ לשליחה: ה־PDF של ההזמנה, או התמונה המסומנת
 *   POST /api/meals-relay/status             → { state, qr? } — מצב הוואטסאפ של ה־worker, והקוד לסריקה כשהוא מחכה לקישור
 * אימות: "Authorization: Bearer <MEALS_WA_RELAY_TOKEN>" — סוד קבוע ב־Vercel ואצל ה־worker של מחשב הבוטים; או מפתח worker משלו
 * (gfw_…, נוצר בניהול → ארוחות → אוטומציה, רק ה־sha256 ב־meal_relay_workers) — כך GOLD-SERVER. בלי אף אחד מהם: 503 / 401.
 *
 * שני workers (הבעלים 30.11: "תתקין וואטסאפ במחשב GOLD-SERVER"): כל פנייה רושמת דופק ל־worker שלה (meal_relay_workers).
 * ה־primary לוקח משימות תמיד; ה־standby רק כשאין primary שפנה בוואטסאפ מחובר ב־5 הדקות האחרונות. worker שהוואטסאפ שלו לא מחובר
 * (מחכה לסריקה, נותק) לא לוקח כלום ולא נחשב חי. ולשניהם יחד: הלקיחה היא update אחד עם for update skip locked — משימה נלקחת פעם אחת.
 * כלל: ok:false על שליחה — רק אחרי שה־worker ווידא בקריאה שההודעה באמת לא יצאה (wa.py מחזיר לפעמים ok:false כשהיא כן יצאה).
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { GOLD_HOST_VERSION } from "@/lib/mes/rules/gold-host";
import { isTestIdem, standbyMayTake, waStateOf, waUsable, workerIdOf, type WaState } from "@/modules/meals/rules/relay-watch";
import { isNtfIdem } from "@/modules/notify/rules/notify";
import { GROUPS_CHAT, isDlvIdem } from "@/lib/mes/rules/dispatch-group";
import { reportIncident } from "@/lib/incidents/incidents.server";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

const digest = (s: string) => createHash("sha256").update(s).digest();

/**
 * שורת לוג למשימה, בלי תוכן ובלי צ׳אט: סוג, מה היא (החלק הראשון של ה־idem — warn / order / team_open …), בדיקה או חי, וניסיון.
 * 29.11: אזהרת 5 הדקות נוצרה ב־10:55 ולא נראתה בקבוצה, ובלי השורה הזו לא היה אפשר לדעת מי לקח אותה ומה חזר
 */
export const jobTag = (j: { kind: string; idem: string; dry_run: boolean; attempts: number }) => `${j.kind}:${j.idem.split(":")[0]}${j.dry_run ? ":dry" : ""}#${j.attempts}`;

/** הטוקן נבדק ב־sha256 ובהשוואה בזמן קבוע; ערך הטוקן לא מודפס אף פעם */
export function relayAuthorized(request: Request): "ok" | "unconfigured" | "denied" {
  const token = process.env.MEALS_WA_RELAY_TOKEN?.trim();
  if (!token || token.length < 32) return "unconfigured";
  const sent = bearer(request);
  return sent && timingSafeEqual(digest(sent), digest(token)) ? "ok" : "denied";
}

const bearer = (request: Request) => (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
export const WORKER_KEY = /^gfw_[0-9a-f]{48}$/;
export const workerKeyHash = (key: string) => createHash("sha256").update(key).digest("hex");

export type RelayWho = { workerId: string; role: "primary" | "standby" };

/**
 * מי פונה. מפתח worker (gfw_…) — ה־worker של השורה שה־sha256 שלה תואם, בתפקיד שנקבע שם (לא מה שהוא אומר על עצמו).
 * הסוד הקבוע — ה־worker לפי ?worker= (ברירת מחדל bot-box), בתפקיד שרשום לו, ו־primary כשאין לו שורה.
 */
export async function relayWho(sql: Awaited<ReturnType<typeof getSql>>, request: Request, url: URL): Promise<RelayWho | "unconfigured" | "denied"> {
  const sent = bearer(request);
  if (sent.startsWith("gfw_")) {
    if (!WORKER_KEY.test(sent)) return "denied";
    const r = (await sql<{ worker_id: string; role: "primary" | "standby" }>`select worker_id, role from meal_relay_workers where token_hash = ${workerKeyHash(sent)}`)[0];
    return r ? { workerId: r.worker_id, role: r.role } : "denied";
  }
  const auth = relayAuthorized(request);
  if (auth !== "ok") return auth;
  // התפקיד נקרא מהשורה בדופק (beat), בלי שאילתה נוספת; worker חדש — primary
  return { workerId: workerIdOf(url.searchParams.get("worker")), role: "primary" };
}

/** דופק ה־worker: נראה עכשיו; ok_at רק כשהוואטסאפ שלו מחובר (או ישן שלא מדווח). הקוד לסריקה נמחק כשהוא כבר לא מחכה לסריקה */
async function beat(sql: Awaited<ReturnType<typeof getSql>>, who: RelayWho, wa: WaState, now: Date, extra: { version?: string; computer?: string; qr?: string } = {}) {
  const at = now.toISOString();
  const ok = waUsable(wa);
  const qr = wa === "waiting_qr" ? (extra.qr ?? null) : "";
  const r = await sql<{ role: string }>`
    insert into meal_relay_workers (worker_id, role, seen_at, ok_at, wa_state, wa_state_at, qr, qr_at, version, computer)
    values (${who.workerId}, ${who.role}, ${at}::timestamptz, ${ok ? at : null}::timestamptz, ${wa}, ${at}::timestamptz, ${qr ?? ""}, ${qr ? at : null}::timestamptz, ${extra.version ?? ""}, ${extra.computer ?? ""})
    on conflict (worker_id) do update set
      seen_at = excluded.seen_at,
      ok_at = coalesce(excluded.ok_at, meal_relay_workers.ok_at),
      wa_state_at = case when meal_relay_workers.wa_state = excluded.wa_state then meal_relay_workers.wa_state_at else excluded.wa_state_at end,
      wa_state = excluded.wa_state,
      qr = case when ${qr === null}::boolean then meal_relay_workers.qr else excluded.qr end,
      qr_at = case when ${qr === null}::boolean then meal_relay_workers.qr_at else excluded.qr_at end,
      version = case when excluded.version <> '' then excluded.version else meal_relay_workers.version end,
      computer = case when excluded.computer <> '' then excluded.computer else meal_relay_workers.computer end
    returning role
  `;
  // התפקיד הרשום גובר על מה שהונח (worker עם הסוד הקבוע שסומן standby)
  return { ok, role: (r[0]?.role ?? who.role) as RelayWho["role"] };
}

const textParam = (v: unknown, n: number) => String(v ?? "").replace(/[^\w .:+-]/g, "").slice(0, n);

const MAX_MEDIA = 8 * 1024 * 1024;
const imageType = (b: Uint8Array) => (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? "image/jpeg" : b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 ? "image/png" : "");

type JobRow = { id: string; plant_id: string; kind: string; chat: string; body: string; file_kind: string; file_ref: string; idem: string; dry_run: boolean; attempts: number; status: string; taken_by: string | null };

export async function handleMealsRelay(request: Request, action: string, now = new Date()): Promise<Response> {
  const url = new URL(request.url);
  const sql = await getSql();
  const who = await relayWho(sql, request, url);
  if (who === "unconfigured") return json({ ok: false, error: "relay not configured" }, 503);
  if (who === "denied") return json({ ok: false, error: "unauthorized" }, 401);
  const method = request.method.toUpperCase();
  const auto = await import("@/modules/meals/server/automation.server");

  if (action === "status" && method === "POST") {
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const wa = waStateOf(body.state);
    // הקוד לסריקה: מחרוזת ה־QR של וואטסאפ (מתחלפת כל ~20 שניות). לא נכתב ללוג
    const qr = typeof body.qr === "string" ? body.qr.slice(0, 1000) : "";
    await beat(sql, who, wa, now, { version: textParam(body.version, 20), computer: textParam(body.computer, 60), qr });
    return json({ ok: true, latest: GOLD_HOST_VERSION });
  }

  if (action === "jobs" && method === "GET") {
    const max = Math.min(10, Math.max(1, Number(url.searchParams.get("max")) || 5));
    const wa = waStateOf(url.searchParams.get("wa"));
    const { ok: usable, role } = await beat(sql, who, wa, now, { version: textParam(url.searchParams.get("v"), 20) });
    // GOLD FLOW Server 0.25.0+ can list its WhatsApp groups (the deliveries-group picker): only it gets that special read
    const canGroups = (url.searchParams.get("caps") ?? "").split(",").includes("groups");
    // the GOLD-SERVER host put the previous version back (host-agent.ps1 Undo-Update; audit #7): an incident of the platform. The host
    // says it at most every 10 minutes while the version is held (whatsapp.mjs heldQuery)
    const held = textParam(url.searchParams.get("held"), 20);
    if (held) {
      const why = textParam(url.searchParams.get("heldWhy"), 200);
      const running = textParam(url.searchParams.get("v"), 20);
      await reportIncident(
        { area: "agents", kind: "agent-update-rollback", severity: "high", key: `agent:rollback:host:${who.workerId}`, message: `GOLD FLOW Server (${who.workerId}) חזר לגרסה ${running || "הקודמת"}: גרסה ${held} לא עלתה${why ? ` (${why})` : ""}. היא לא תותקן שוב 6 שעות`, fixHint: "בדקו את logs ב־GOLD SERVER (host-agent); גרסה מתוקנת תותקן מעצמה", detail: { held, why, running, worker: who.workerId } },
        { sql, now },
      );
    }
    // וואטסאפ לא מחובר (מחכה לסריקה, נותק): לא לוקח כלום, ולא נחשב חי
    if (!usable) return json({ ok: true, jobs: [], paused: wa, latest: GOLD_HOST_VERSION });
    // ה־worker חי: נרשם קודם, כדי שהודעה לבעלים על משימה שהתיישנה תצא בוואטסאפ ולא תיפול למייל
    await sql`update meal_auto_settings set relay_seen_at = ${now.toISOString()}::timestamptz where enabled`;
    // עותק המתנה כשהראשי חי: לא לוקח כלום חוץ מהודעת ניסיון שמיועדת לו (idem שמתחיל wtest:<worker id>)
    let onlyTest = false;
    if (role === "standby") {
      const workers = await sql<{ worker_id: string; role: "primary" | "standby"; ok_at: string | null }>`select worker_id, role, to_json(ok_at)#>>'{}' as ok_at from meal_relay_workers`;
      // ה־primary חי ומחובר: עותק ההמתנה רק מדווח שהוא כאן
      if (!standbyMayTake(who.workerId, workers.map((w) => ({ workerId: w.worker_id, role: w.role, okAt: w.ok_at })), now)) onlyTest = true;
    }
    // ואז מה שהתיישן: לא נמסר ל־worker ולא יוצא באיחור (automation.server.ts expireStaleJobs)
    await auto.expireStaleJobs(sql, now);
    // משימה שנלקחה ולא חזרה תוך 10 דקות: חוזרת עם verify — ה־worker בודק בקבוצה לפני שהוא שולח שוב
    const jobs = await sql<JobRow>`
      with picked as (
        select id from meal_wa_jobs
        where (status = 'pending' or (status = 'taken' and taken_at < ${new Date(now.getTime() - 10 * 60_000).toISOString()}::timestamptz and split_part(idem, ':', 1) <> 'wtest'))
          -- הודעת ניסיון: רק ה־worker שביקשו (idem wtest:<worker>:…), ואף פעם לא לקיחה חוזרת (לא נשלחת פעמיים)
          and (split_part(idem, ':', 1) <> 'wtest' or split_part(idem, ':', 2) = ${who.workerId})
          and (${!onlyTest}::boolean or split_part(idem, ':', 1) = 'wtest' or (chat = ${GROUPS_CHAT} and ${canGroups}::boolean))
          -- the groups list (deliveries-group picker): only a worker that can answer it; any copy may, also a standby
          and (chat <> ${GROUPS_CHAT} or ${canGroups}::boolean)
          -- מודול כבוי במפעל = כאילו לא קיים: שום משימה שלו לא יוצאת. הודעות למנהלים (idem ntf:…, מודול notify) — לפי המודול שלהן
          -- תקלות לבעל הפלטפורמה (idem inc:…, src/lib/incidents): תמיד יוצאות, בלי תלות במודול — ערוץ החירום לא נסגר עם מודול
          and (
            (split_part(idem, ':', 1) not in ('ntf', 'inc', 'dlv') and exists (select 1 from plant_modules m where m.plant_id = meal_wa_jobs.plant_id and m.module_id = 'meals' and m.enabled))
            or (split_part(idem, ':', 1) = 'ntf' and exists (select 1 from plant_modules m where m.plant_id = meal_wa_jobs.plant_id and m.module_id = 'notify' and m.enabled))
            or split_part(idem, ':', 1) = 'inc'
            -- the deliveries group (idem dlv:…, the owner 15.12): while the plant's logistics bot has a key and a group
            or (split_part(idem, ':', 1) = 'dlv' and exists (select 1 from logistics_bot b where b.plant_id = meal_wa_jobs.plant_id and b.key_hash <> ''))
          )
        order by created_at limit ${max} for update skip locked
      )
      update meal_wa_jobs j set status = 'taken', taken_at = ${now.toISOString()}::timestamptz, attempts = j.attempts + 1, taken_by = ${who.workerId}
      from picked where j.id = picked.id
      returning j.id, j.plant_id, j.kind, j.chat, j.body, j.file_kind, j.file_ref, j.idem, j.dry_run, j.attempts, j.status, j.taken_by
    `;
    if (onlyTest && !jobs.length) return json({ ok: true, jobs: [], standby: true, latest: GOLD_HOST_VERSION });
    const sends = jobs.filter((j) => j.kind !== "read");
    if (sends.length) console.log(`[meals-relay] handed to ${who.workerId} ${sends.map(jobTag).join(" ")}${jobs.length > sends.length ? ` +${jobs.length - sends.length} read` : ""}`);
    return json({
      ok: true,
      latest: GOLD_HOST_VERSION,
      jobs: jobs.map((j) => ({
        id: j.id,
        kind: j.kind,
        chat: j.chat,
        text: j.body,
        dryRun: j.dry_run,
        verify: j.attempts > 1,
        file: j.file_kind ? `/api/meals-relay/file?job=${j.id}` : null,
        fileName: j.file_kind === "order_pdf" ? `הזמנת-צהריים-${j.file_ref}.pdf` : j.file_kind === "quote_pdf" ? "הצעת-מחיר.pdf" : j.file_kind === "hours_pdf" ? "דוח-שעות.pdf" : j.file_kind === "image" ? "menu.jpg" : null,
      })),
    });
  }

  if (action === "result" && method === "POST") {
    const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    const job = (await sql<JobRow>`select id, plant_id, kind, chat, body, file_kind, file_ref, idem, dry_run, attempts, status, taken_by from meal_wa_jobs where id = ${String(body.id ?? "")}`)[0];
    if (!job) return json({ ok: false, error: "unknown job" }, 404);
    if (job.status === "done" || (job.status === "failed" && isTestIdem(job.idem))) return json({ ok: true, already: true });
    const ok = body.ok === true;
    // כישלון מ־worker שכבר לא מחזיק במשימה (היא חזרה לתור ונלקחה ע״י השני): לא נוגעים — זה שמחזיק בה עכשיו בודק בצ׳אט ומדווח.
    // הצלחה מתקבלת מכל worker: ההודעה יצאה, ומי שמחזיק בה עכשיו ימצא אותה בצ׳אט ולא ישלח שוב
    if (!ok && job.taken_by && job.taken_by !== who.workerId) {
      console.log(`[meals-relay] result ${jobTag(job)} from ${who.workerId} ignored: taken by ${job.taken_by}`);
      return json({ ok: true, ignored: true });
    }
    if (job.kind === "read") {
      if (!ok) {
        await sql`update meal_wa_jobs set status = 'failed', error = ${String(body.error ?? "").slice(0, 300)}, done_at = ${now.toISOString()}::timestamptz where id = ${job.id}`;
        return json({ ok: true });
      }
      // the list of the server's WhatsApp groups (deliveries-group picker): stored as the plant's list, never as messages of a chat
      if (isDlvIdem(job.idem) && job.chat === GROUPS_CHAT) {
        await (await import("@/lib/mes/dispatch-group.server")).storeGroupList(sql, job.plant_id, Array.isArray(body.messages) ? body.messages : [], now);
        await sql`update meal_wa_jobs set status = 'done', done_at = ${now.toISOString()}::timestamptz where id = ${job.id}`;
        return json({ ok: true, wantMedia: [] });
      }
      const want = await auto.ingestRead(sql, job, Array.isArray(body.messages) ? body.messages : [], now);
      await sql`update meal_wa_jobs set status = 'done', done_at = ${now.toISOString()}::timestamptz where id = ${job.id}`;
      // the deliveries group for the logistics bot (idem dlv:…): its messages are the bot's, never the lunch logic, no image upload
      if (isDlvIdem(job.idem)) {
        await (await import("@/lib/mes/dispatch-group.server")).onGroupRead(sql, job.plant_id, job.chat);
        return json({ ok: true, wantMedia: [] });
      }
      // a manager's 1:1 chat read for the WhatsApp notifications (module notify): its replies, never the lunch logic, never an image upload
      if (isNtfIdem(job.idem)) {
        await (await import("@/modules/notify/server/notify.server")).onNotifyRead(sql, job.plant_id, job.chat, now);
        return json({ ok: true, wantMedia: [] });
      }
      if (!want.length) await auto.react(sql, job.plant_id, now);
      return json({ ok: true, wantMedia: want });
    }
    console.log(`[meals-relay] result ${jobTag(job)} ${ok ? "ok" : `failed: ${String(body.error ?? "").replace(/\s+/g, " ").slice(0, 120)}`}`);
    await auto.onJobResult(sql, job, ok, String(body.waMessageId ?? ""), String(body.error ?? ""), now);
    return json({ ok: true });
  }

  if (action === "media" && method === "POST") {
    const job = (await sql<JobRow>`select id, plant_id, kind, chat from meal_wa_jobs where id = ${url.searchParams.get("job") ?? ""} and kind = 'read'`)[0];
    const msg = url.searchParams.get("msg") ?? "";
    if (!job || !msg) return json({ ok: false, error: "unknown job or message" }, 404);
    const bytes = new Uint8Array(await request.arrayBuffer());
    if (bytes.length > MAX_MEDIA) return json({ ok: false, error: "image too large" }, 413);
    const type = imageType(bytes);
    if (!type) return json({ ok: false, error: "not a JPEG or PNG image" }, 415);
    const exists = await sql`select 1 from meal_wa_messages where plant_id = ${job.plant_id} and chat = ${job.chat} and msg_id = ${msg} and kind = 'image'`;
    if (!exists.length) return json({ ok: false, error: "unknown message" }, 404);
    const { saveBytes } = await import("@/lib/mes/files/blob.server");
    const ref = await saveBytes(job.plant_id, "meals", Buffer.from(bytes), type);
    if (!ref) return json({ ok: false, error: "storage unavailable" }, 503);
    await sql`update meal_wa_messages set media_ref = ${ref} where plant_id = ${job.plant_id} and chat = ${job.chat} and msg_id = ${msg}`;
    const did = await auto.react(sql, job.plant_id, now);
    return json({ ok: true, did });
  }

  if (action === "file" && method === "GET") {
    const job = (await sql<JobRow & { plant_name: string }>`
      select j.id, j.plant_id, j.kind, j.file_kind, j.file_ref, p.name as plant_name from meal_wa_jobs j join plants p on p.id = j.plant_id
      where j.id = ${url.searchParams.get("job") ?? ""} and j.kind = 'send_file'
    `)[0];
    if (!job) return json({ ok: false, error: "unknown job" }, 404);
    if (job.file_kind === "order_pdf") {
      const day = /^\d{4}-\d{2}-\d{2}$/.test(job.file_ref) ? job.file_ref : israelYmd(now);
      const { orderPdf, orderFileName } = await import("@/modules/meals/server/views.server");
      const pdf = await orderPdf(sql, job.plant_id, job.plant_name, day);
      return new Response(Buffer.from(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(orderFileName(day, "pdf"))}`, "cache-control": "no-store" } });
    }
    const { readStored } = await import("@/lib/mes/files/blob.server");
    const stored = await readStored(job.file_ref);
    if (!stored) return json({ ok: false, error: "file not found" }, 404);
    return new Response(new Uint8Array(stored.bytes), { headers: { "content-type": stored.contentType || "image/jpeg", "cache-control": "no-store" } });
  }

  return json({ ok: false, error: `unknown action: ${method} ${action}` }, 404);
}
