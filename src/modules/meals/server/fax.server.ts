/**
 * הזמנת הצהריים בפקס דרך סוכן ההדפסה ו"משרד ב" (בעלים 15.11.2026). server-only.
 *
 * • queueFax: עבודת "fax" בתור של סוכן ההדפסה — ה־PDF של ההזמנה (אותו קובץ, עם שורת הבוט למעלה) ושורת הפקס של Lexmark,
 *   ושורה ב־meal_fax_log. פקס אחד ליום, אלא אם ביקשו שליחה חוזרת או גרסה מתוקנת. רק א'–ה' ורק כשיש הזמנה.
 * • onFaxResult: הסוכן דיווח. נכשל — עוד ניסיון בעוד 3 דקות, עד 3; אחרי השלישי — נכשל סופית ודיווח לניטור התקלות.
 * • faxStatus: מה הבוט רואה ב־GET /api/meals-bot/fax.
 * • בדיקות: kind "test" (למספר אחר, למשל הפקס של המשרד), dryRun (הסוכן בונה ולא שולח), kind "probe" (הסוכן קורא את
 *   דפי הניהול של המדפסת ומחזיר אותם — כך נלמד איך מזהים "הפקס עבר").
 *
 * לא עושה: לא שולח בעצמו — רק מכניס לתור. לא שולח לווטסאפ (הבוט).
 */
import { reportIncident } from "@/lib/incidents/incidents.server";
import { getSql, type Sql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import { isMealDay } from "@/modules/meals/rules/meals";
import { orderPrinter } from "@/lib/mes/rules/order-form";
import { agentOnlineInterval } from "@/lib/mes/rules/agent-wait";
import { notePrintWork, withHeartbeat } from "@/lib/mes/print-wake.server";
import { dialNumber, FAX_EXPIRES_MINUTES, FAX_PROBE_PATHS, faxTarget, nextAttempt, pjlLines } from "@/modules/meals/rules/fax";
import { MesError } from "@/lib/mes/api/core";

export type FaxSettings = { enabled: boolean; number: string; prefix: string; printerId: string; pjl: string; mode: "pcl" | "ps" | "driver" };

export async function faxSettings(sql: Sql, plantId: string): Promise<FaxSettings> {
  const r = (
    await sql<{ fax_enabled: boolean; fax_number: string; fax_prefix: string; fax_printer_id: string; fax_pjl: string; fax_mode: string }>`
      select fax_enabled, fax_number, fax_prefix, fax_printer_id, fax_pjl, fax_mode from meal_settings where plant_id = ${plantId}
    `
  )[0];
  return { enabled: Boolean(r?.fax_enabled), number: r?.fax_number ?? "", prefix: r?.fax_prefix ?? "", printerId: r?.fax_printer_id ?? "", pjl: r?.fax_pjl ?? "", mode: r?.fax_mode === "driver" || r?.fax_mode === "ps" ? r.fax_mode : "pcl" };
}

/** המדפסת לפקס: מה שנבחר בהגדרות, אחרת "משרד ב" (כמו אישור הזמנה) */
async function faxPrinter(sql: Sql, plantId: string, chosen: string): Promise<{ id: string; name: string; target: string }> {
  const rows = await sql<{ id: string; name: string; queue_name: string; location: string }>`
    select id, name, queue_name, location from printers where plant_id = ${plantId} and active = true and partner_id = ''
  `;
  const hit = rows.find((r) => r.id === chosen) ?? rows.find((r) => r.id === orderPrinter(rows.map((p) => ({ id: p.id, name: p.name, location: p.location, ready: true }))));
  if (!hit) throw new MesError("לא נמצאה מדפסת לפקס. בוחרים אותה בניהול → ארוחות");
  return { id: hit.id, name: hit.name, target: hit.queue_name };
}

/** סוכן הדפסה של המפעל פנה לאחרונה (לבוט: gold-server כבוי → להתריע) */
export async function agentOnline(sql: Sql, plantId: string): Promise<boolean> {
  const rows = await sql<{ id: string; online: boolean }>`
    select id, coalesce(last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online from print_agents where plant_id = ${plantId} and partner_id = ''
  `;
  // הפעימה בזיכרון (hello מהיר בלילה, print-wake.server.ts) נחשבת כמו last_seen
  return (await withHeartbeat(rows)).some((a) => a.online);
}

export type FaxRequest = {
  day?: string;
  /** order — ההזמנה למסעדה; test — אותה הזמנה למספר אחר; probe — בדיקת המדפסת, בלי פקס */
  kind: "order" | "test" | "probe";
  number?: string;
  dryRun?: boolean;
  /** שליחה חוזרת / גרסה מתוקנת: גם כשכבר נשלח היום */
  resend?: boolean;
  requestedBy: string;
};

export type FaxLogRow = { id: string; day: string; kind: string; number: string; status: string; pages: number; attempts: number; error: string; detail: string; dryRun: boolean; requestedBy: string; createdAt: string; updatedAt: string };

const toRow = (r: Record<string, unknown>): FaxLogRow => ({
  id: String(r.id),
  day: String(r.day),
  kind: String(r.kind),
  number: String(r.number),
  status: String(r.status),
  pages: Number(r.pages) || 0,
  attempts: Number(r.attempts) || 0,
  error: String(r.error ?? ""),
  detail: String(r.detail ?? ""),
  dryRun: Boolean(r.dry_run),
  requestedBy: String(r.requested_by ?? ""),
  createdAt: new Date(r.created_at as string).toISOString(),
  updatedAt: new Date(r.updated_at as string).toISOString(),
});

/** פקס שכבר בדרך או נשלח היום (לא נכשל, לא בדיקה) — חוסם שליחה כפולה */
const LIVE = ["queued", "sent_to_printer", "fax_ok"];

export async function queueFax(plantId: string, plantName: string, req: FaxRequest): Promise<{ log: FaxLogRow; duplicate: boolean }> {
  const sql = await getSql();
  const day = req.day || israelYmd();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new MesError("תאריך לא תקין");
  const settings = await faxSettings(sql, plantId);
  if (req.kind === "order" && !settings.enabled) throw new MesError("שליחת הפקס כבויה. מפעילים בניהול → ארוחות");
  if (req.kind === "order" && !isMealDay(day)) throw new MesError("ביום הזה לא מזמינים ארוחות");
  const number = req.kind === "probe" ? "" : dialNumber(settings.prefix, req.kind === "test" ? req.number ?? "" : settings.number);
  if (req.kind !== "probe" && !number) throw new MesError(req.kind === "test" ? "מספר פקס לבדיקה לא תקין" : "חסר מספר הפקס של המסעדה. קובעים בניהול → ארוחות");

  if (req.kind === "order" && !req.resend && !req.dryRun) {
    const live = (await sql<Record<string, unknown>>`
      select * from meal_fax_log where plant_id = ${plantId} and day = ${day}::date and kind = 'order' and not dry_run and status = any(${LIVE})
      order by created_at desc limit 1
    `)[0];
    if (live) return { log: toRow(live), duplicate: true };
  }

  const printer = await faxPrinter(sql, plantId, settings.printerId);
  const id = crypto.randomUUID();
  let payload: Record<string, unknown>;
  let pages = 0;
  if (req.kind === "probe") {
    payload = { probe: true, paths: FAX_PROBE_PATHS };
  } else {
    const { loadMenu, toOrder } = await import("@/modules/meals/api");
    const [menu, rows] = await Promise.all([
      loadMenu(sql, plantId, day),
      sql<import("@/modules/meals/api").OrderDb>`
        select o.user_id, coalesce(m.display_name, o.user_name) as user_name, o.items, o.note, o.note_he, o.approved_by, o.updated_at
        from meal_orders o left join members m on m.user_id = o.user_id and m.plant_id = o.plant_id
        where o.plant_id = ${plantId} and o.day = ${day}::date and not o.late order by 2
      `,
    ]);
    if (!rows.length && req.kind === "order") throw new MesError("אין הזמנות ביום הזה — לא שולחים פקס");
    const { restaurantPdf } = await import("@/modules/meals/server/pdf.server");
    const pdf = await restaurantPdf({ plantName, day, orders: rows.map(toOrder), menu, banner: true });
    const { PDFDocument } = await import("pdf-lib");
    pages = (await PDFDocument.load(pdf)).getPageCount();
    const title = `Gold Flow lunch ${day}`;
    // mode driver (סוכן 1.6.0, הדרך שעבדה 15.11): דרך תור הפקס של Lexmark לקובץ, הסוכן מחליף את המספר בשורת ה־LFAX שלו.
    // pcl: הסוכן בונה PCL 5 (הודפס במקום פקס). ps: חסום בסוכן מחוץ לבדיקה בלי שליחה
    payload = { number, title, mode: settings.mode, dryRun: Boolean(req.dryRun), pdf: Buffer.from(pdf).toString("base64"), pjl: pjlLines(settings.pjl, number, title) };
  }
  const jobId = crypto.randomUUID();
  await sql`
    insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload, expires_at)
    values (${jobId}, ${plantId}, ${printer.id}, 'meals', 1, 'queued', ${req.kind === "probe" ? "בדיקת מדפסת לפקס" : `פקס הזמנת צהריים ${day}`}, ${faxTarget(settings.mode, req.kind, printer.target)},
            ${req.kind === "probe" ? "fax-probe" : "fax"}, ${JSON.stringify(payload)}, now() + make_interval(mins => ${FAX_EXPIRES_MINUTES}))
  `;
  await notePrintWork(plantId);
  const row = (await sql<Record<string, unknown>>`
    insert into meal_fax_log (id, plant_id, day, kind, number, status, pages, attempts, job_id, dry_run, requested_by)
    values (${id}, ${plantId}, ${day}::date, ${req.kind}, ${number}, 'queued', ${pages}, 1, ${jobId}, ${Boolean(req.dryRun)}, ${req.requestedBy})
    returning *
  `)[0]!;
  return { log: toRow(row), duplicate: false };
}

/**
 * הסוכן סיים עבודת פקס (מתוך /api/print-agent/result). ok + status: sent_to_printer / dry_run / probe (ו־fax_ok / fax_failed
 * כשהסוכן יודע). נכשל — ניסיון נוסף בעוד 3 דקות, עד 3; אחרי השלישי — נכשל סופית ודיווח לניטור התקלות.
 */
export async function onFaxResult(jobId: string, ok: boolean, error: string, status: string, detail: string): Promise<void> {
  const sql = await getSql();
  const log = (await sql<Record<string, unknown>>`select * from meal_fax_log where job_id = ${jobId}`)[0];
  if (!log) return;
  const known = ["sent_to_printer", "fax_ok", "fax_failed", "dry_run", "probe"];
  const finalOk = ok && status !== "fax_failed";
  if (finalOk) {
    const next = known.includes(status) ? status : "sent_to_printer";
    await sql`update meal_fax_log set status = ${next}, error = '', detail = ${detail.slice(0, 20000)}, updated_at = now() where id = ${String(log.id)} and plant_id = ${String(log.plant_id)}`;
    return;
  }
  const attempts = Number(log.attempts) || 1;
  const why = error || "הפקס לא נשלח";
  const plan = nextAttempt(attempts);
  // בדיקת מדפסת ובדיקה בלי שליחה לא חוזרות
  if (plan.retry && log.kind !== "probe" && !log.dry_run) {
    const job = (await sql<{ printer_id: string; target: string; format: string; payload: string | null; detail: string }>`
      select printer_id, target, format, payload, detail from print_jobs where id = ${jobId} and plant_id = ${String(log.plant_id)}
    `)[0];
    if (job?.payload) {
      const again = crypto.randomUUID();
      await sql`
        insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload, not_before, expires_at)
        values (${again}, ${String(log.plant_id)}, ${job.printer_id}, 'meals', 1, 'queued', ${job.detail}, ${job.target}, ${job.format}, ${job.payload},
                ${plan.at.toISOString()}::timestamptz, ${plan.at.toISOString()}::timestamptz + make_interval(mins => ${FAX_EXPIRES_MINUTES}))
      `;
      await notePrintWork(String(log.plant_id));
      await sql`update meal_fax_log set status = 'queued', attempts = ${attempts + 1}, job_id = ${again}, error = ${`ניסיון ${attempts}: ${why}`}, updated_at = now() where id = ${String(log.id)} and plant_id = ${String(log.plant_id)}`;
      return;
    }
  }
  await sql`update meal_fax_log set status = ${status === "fax_failed" ? "fax_failed" : "failed"}, error = ${why}, detail = ${detail.slice(0, 20000)}, updated_at = now() where id = ${String(log.id)} and plant_id = ${String(log.plant_id)}`;
  if (log.kind === "order" && !log.dry_run) {
    await import("@/lib/error-report/report.server")
      .then((m) => m.reportServerError(Object.assign(new Error(`meal fax failed after ${attempts} attempts: ${why.replace(/\d{6,}/g, "[n]")}`), { incident: true })))
      .catch(() => {});
    // the order fax to the restaurant did not go through: an incident for the platform owner (the owner 10.12.2026)
    await reportIncident({ plantId: String(log.plant_id), area: "meals", kind: "fax", severity: "high", key: "meals:fax", message: `הפקס עם ההזמנה למסעדה לא עבר אחרי ${attempts} ניסיונות`, detail: { why, status }, fixHint: "בדקו את סוכן ההדפסה ב־gold-server ואת קו הפקס; אפשר לשלוח את ה־PDF ידנית למסעדה" }, { sql });
  }
}

/** עבודת פקס שפג תוקפה בתור (הסוכן לא לקח אותה) — נכשלת ביומן */
export async function expireFaxes(sql: Sql, plantId: string): Promise<void> {
  const gone = await sql<{ id: string }>`
    update print_jobs set status = 'failed', finished_at = now(), payload = null, error = 'הפקס לא נשלח — סוכן ההדפסה (gold-server) לא היה מחובר'
    where plant_id = ${plantId} and format in ('fax', 'fax-probe') and status = 'queued' and expires_at <= now()
    returning id
  `;
  for (const j of gone) {
    await sql`update meal_fax_log set status = 'failed', error = 'הפקס לא נשלח — סוכן ההדפסה (gold-server) לא היה מחובר', updated_at = now() where job_id = ${j.id} and status = 'queued'`;
  }
}

export async function faxLog(sql: Sql, plantId: string, day?: string): Promise<FaxLogRow[]> {
  const rows = day
    ? await sql<Record<string, unknown>>`select * from meal_fax_log where plant_id = ${plantId} and day = ${day}::date order by created_at desc limit 20`
    : await sql<Record<string, unknown>>`select * from meal_fax_log where plant_id = ${plantId} order by created_at desc limit 30`;
  return rows.map(toRow);
}

/** מה שהבוט רואה: האם הפקס פעיל, האם gold-server מחובר, והשליחות של היום */
export async function faxStatus(plantId: string, day: string) {
  const sql = await getSql();
  const [settings, online, log] = await Promise.all([faxSettings(sql, plantId), agentOnline(sql, plantId), faxLog(sql, plantId, day)]);
  const order = log.find((r) => r.kind === "order" && !r.dryRun) ?? null;
  return { enabled: settings.enabled, agentOnline: online, status: order?.status ?? "none", attempts: order?.attempts ?? 0, error: order?.error ?? "", log };
}
