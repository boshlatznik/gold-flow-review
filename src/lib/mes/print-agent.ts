/**
 * סוכן הדפסה: הדפסה מהענן למדפסות ברשת המקומית של המפעל.
 *
 * האתר בענן לא רואה את הרשת של המפעל. לכן:
 *   1. האתר שם עבודת הדפסה בתור (print_jobs, status = 'queued') עם התוכן המוכן להדפסה.
 *   2. הסוכן (agent/netiv-print-agent.ps1) רץ על מחשב במפעל, שואל את האתר כל 2 שניות אם יש עבודה,
 *      לוקח אותה, שולח למדפסת, ומדווח 'done' או 'failed'.
 *   3. המסך שהדפיס בודק את מצב העבודה (printJobStatus) ומראה "הודפס" או את השגיאה.
 * הסוכן רק פונה החוצה לאתר, אז אין צורך לפתוח פורטים בראוטר של המפעל.
 *
 * כתובות יעד (printers.queue_name):
 *   10.20.30.252  או  10.20.30.252:9100   מדפסת רשת, שליחה גולמית לפורט (מדבקות Brother ועוד)
 *   win:<שם המדפסת ב־Windows>           מדפסת שמותקנת במחשב של הסוכן, הדפסה דרך הדרייבר (מסמכי A4)
 *
 * אבטחה: לכל סוכן מפתח משלו. נשמר רק ה־SHA-256 של המפתח. מנהל יוצר ומבטל מפתחות במסך ניהול → מדפסות.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { rolesOf } from "@/lib/mes/rules/roles";
import { AGENT_VERSION, agentOnlineInterval } from "@/lib/mes/rules/agent-wait";
import { OFFLINE_WAIT_HOURS } from "@/lib/mes/rules/print-wait";
import { MesError, settle as settleWith, type Result } from "@/lib/mes/api/core";

class AgentError extends MesError {}

const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי לעדכן את סוכן ההדפסה");

function str(v: unknown, max = 80): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

/** owner = הגדרת מחשבי ההדפסה — שמורה לבעלים (משתמש, 16.10.2026: "ניהול ברמת התוכנה וההתקנה הראשונית — רק לבעלים") */
async function memberPlant(userId: string, owner = false): Promise<string> {
  const sql = await getSql();
  const rows = await sql<{ plant_id: string; role: string; roles: string | null }>`select plant_id, role, roles from members where user_id = ${userId}`;
  const row = rows[0];
  if (!row) throw new AgentError("אין מפעל לחשבון");
  if (owner && !(row.role === "manager" && rolesOf(row.roles).includes("owner"))) throw new AgentError("ההגדרה הזו שמורה לבעלים");
  return row.plant_id;
}

export async function hashToken(token: string): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha256").update(token).digest("hex");
}

/**
 * האם להדפיס דרך הסוכן. באתר בענן (DATABASE_URL) תמיד, כי השרת לא רואה את רשת המפעל.
 * במחשב המקומי השרת שולח ישירות, אלא אם PRINT_VIA_AGENT=true.
 */
export function printViaAgent(): boolean {
  const flag = process.env.PRINT_VIA_AGENT?.trim();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return Boolean(process.env.DATABASE_URL?.trim());
}

export type PrintFormat = "ql-raster" | "raw" | "png-pages";

/** עבודה חדשה בתור. payload: base64 (רסטר/גולמי) או JSON עם עמודים (png-pages). */
export async function queuePrintJob(input: {
  plantId: string;
  printerId: string;
  target: string;
  format: PrintFormat;
  payload: string;
  copies: number;
  centerId: string;
  refId: string;
  detail: string;
  /** תעודה או הזמנה: נשמרת עד שהיא מודפסת, ולא פגה אחרי רבע שעה */
  keep?: boolean;
}): Promise<string> {
  const sql = await getSql();
  const id = crypto.randomUUID();
  // nothing that prints there is connected (the plant's line is down, the owner 13.12): the job waits for the line, up to 12 hours,
  // instead of expiring after 15 minutes (rules/print-wait.ts). A kept job (a delivery note) waits anyway
  const waits = !input.keep && !(await (await import("@/lib/mes/print-path.server")).printPathOnline(sql, input.plantId, input.printerId));
  await sql`
    insert into print_jobs (id, plant_id, printer_id, pallet_id, center_id, copies, status, detail, target, format, payload, keep, expires_at)
    values (
      ${id}, ${input.plantId}, ${input.printerId}, ${input.refId || null}, ${input.centerId || "pack"}, ${input.copies},
      ${"queued"}, ${input.detail}, ${input.target}, ${input.format}, ${input.payload}, ${input.keep ?? false},
      ${waits ? new Date(Date.now() + OFFLINE_WAIT_HOURS * 3_600_000).toISOString() : null}::timestamptz
    )
  `;
  // עבודה חדשה בתור: הסוכנים לא יענו "אין עבודה" מהזיכרון (print-wake.server.ts)
  await (await import("@/lib/mes/print-wake.server")).notePrintWork(input.plantId);
  return id;
}

/** waitsForLine: made while the plant's print computer could not be reached; it prints by itself when it is back (rules/print-wait.ts) */
export type PrintJobState = { id: string; status: "queued" | "printing" | "done" | "failed" | "sent" | "cancelled"; error: string; agentOnline: boolean; waitsForLine: boolean };

/** מצב עבודה, בשביל "נשלח… הודפס" במסך. agentOnline: הסוכן דיבר עם האתר בדקה האחרונה. */
/** עובד פתח חלון שמדפיס: הסוכנים של המפעל שואלים כל 2 שניות בשתי הדקות הבאות (rules/agent-wait). בלי לחכות לתשובה */
export const wakePrintAgents = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const sql = await getSql();
      const woken = await sql<{ plant_id: string }>`
        update print_agents set wake_until = now() + interval '2 minutes'
        where plant_id = (select plant_id from members where user_id = ${context.userId}) and partner_id = ''
        returning plant_id
      `;
      if (woken[0]) await (await import("@/lib/mes/print-wake.server")).noteAwake(woken[0].plant_id);
      return true;
    });
  });

export const printJobStatus = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<PrintJobState>> => {
    return settle(async () => {
      const plantId = await memberPlant(context.userId);
      const sql = await getSql();
      const rows = await sql<{ id: string; status: string; error: string; waits: boolean }>`
        select id, status, error, (expires_at is not null and not keep and format not in ('fax', 'fax-probe')) as waits from print_jobs where id = ${id} and plant_id = ${plantId}
      `;
      const job = rows[0];
      if (!job) throw new AgentError("עבודת ההדפסה לא נמצאה");
      const agents = await sql<{ id: string; online: boolean }>`
        select id, coalesce(last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online from print_agents where plant_id = ${plantId}
      `;
      // בלילה, כש־PRINT_FAST_PATH דולק, hello מהיר לא כותב ל־last_seen: הפעימה בזיכרון
      const { withHeartbeat } = await import("@/lib/mes/print-wake.server");
      const alive = (await withHeartbeat(agents)).some((a) => a.online);
      return { id: job.id, status: job.status as PrintJobState["status"], error: job.error ?? "", agentOnline: alive, waitsForLine: Boolean(job.waits) };
    });
  });

export type DiscoveredPrinter = { target: string; name: string; model: string };
export type PrintAgentCard = { id: string; name: string; computer: string; version: string; lastSeen: string; online: boolean; printers: number; discovered: DiscoveredPrinter[]; backup: boolean; outdated: boolean; latest: string };

export const listPrintAgents = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PrintAgentCard[]>> => {
    return settle(async () => {
      const plantId = await memberPlant(context.userId, true);
      const sql = await getSql();
      // מפתח שנוצר ולא התחבר תוך יממה — לא נשאר ברשימה (משתמש, 19.10.2026: "הסוכנים שבוטלו עדיין מופיעים").
      // מחשב שהתחבר פעם — נשאר גם כשהוא לא מחובר עכשיו (גיבוי, מחשב כבוי); מבטלים אותו ב"ביטול מפתח"
      await sql`delete from print_agents where plant_id = ${plantId} and partner_id = '' and last_seen is null and created_at < now() - interval '1 day'`;
      const rows = await sql<{ id: string; name: string; computer: string; version: string; last_seen: string | null; online: boolean; printers: number; discovered: string; backup: boolean }>`
        select a.id, a.name, a.computer, a.version, a.last_seen::text as last_seen, a.discovered, a.backup,
               coalesce(a.last_seen > now() - ${agentOnlineInterval(new Date())}::interval, false) as online,
               (select count(*)::int from printers p where p.agent_id = a.id and p.active = true) as printers
        from print_agents a
        where a.plant_id = ${plantId} and a.partner_id = ''
        order by a.created_at
      `;
      // הפעימה בזיכרון (hello מהיר בלילה) נחשבת: אחרת סוכן תקין נראה מנותק בניהול
      const { withHeartbeat: heartbeats } = await import("@/lib/mes/print-wake.server");
      const merged = new Map((await heartbeats(rows.map((r) => ({ id: r.id, online: Boolean(r.online) })))).map((m) => [m.id, m]));
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        computer: row.computer,
        version: row.version,
        lastSeen: merged.get(row.id)?.seenAt && (!row.last_seen || merged.get(row.id)!.seenAt! > Date.parse(row.last_seen)) ? new Date(merged.get(row.id)!.seenAt!).toISOString() : (row.last_seen ?? ""),
        online: merged.get(row.id)?.online ?? Boolean(row.online),
        printers: Number(row.printers) || 0,
        backup: Boolean(row.backup),
        // גרסה ישנה (1.0.0 לא מתעדכנת לבד ולא מקשיבה לכמה לחכות) — התקנה מחדש במחשב, המפתח נשמר שם
        outdated: Boolean(row.version) && row.version !== AGENT_VERSION,
        latest: AGENT_VERSION,
        discovered: (() => {
          try {
            const list = JSON.parse(row.discovered || "[]") as unknown;
            return Array.isArray(list) ? (list as DiscoveredPrinter[]).slice(0, 60) : [];
          } catch {
            return [];
          }
        })(),
      }));
    });
  });

/** מפתח חדש לסוכן. מוצג פעם אחת בלבד: אחר כך שמור רק ה־hash שלו. */
export const createPrintAgent = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 60) || "מחשב הדפסה")
  .middleware([authMiddleware])
  .handler(async ({ data: name, context }): Promise<Result<{ id: string; token: string }>> => {
    return settle(async () => {
      const plantId = await memberPlant(context.userId, true);
      const { randomBytes } = await import("node:crypto");
      const token = `npa_${randomBytes(24).toString("hex")}`;
      const id = crypto.randomUUID();
      const sql = await getSql();
      await sql`
        insert into print_agents (id, plant_id, name, token_hash) values (${id}, ${plantId}, ${name}, ${await hashToken(token)})
      `;
      return { id, token };
    });
  });

/** סוכן גיבוי: מדפיס רק כשאין סוכן ראשי מחובר (משתמש, 18.10.2026 — ה־NUC גיבוי ל־GOLD-SERVER) */
export const setPrintAgentBackup = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    return { id: str(o.id, 80), backup: o.backup === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const plantId = await memberPlant(context.userId, true);
      const sql = await getSql();
      const done = await sql<{ id: string }>`update print_agents set backup = ${data.backup} where id = ${data.id} and plant_id = ${plantId} and partner_id = '' returning id`;
      if (!done[0]) throw new AgentError("הסוכן לא נמצא");
      await (await import("@/lib/mes/print-wake.server")).forgetAgent(data.id);
      return data.backup;
    });
  });

/** ביטול מפתח: הסוכן מפסיק לקבל עבודות מיד. */
export const deletePrintAgent = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const plantId = await memberPlant(context.userId, true);
      const sql = await getSql();
      await sql`update printers set agent_id = null where agent_id = ${id} and plant_id = ${plantId} and partner_id = ''`;
      const gone = await sql<{ id: string }>`delete from print_agents where id = ${id} and plant_id = ${plantId} and partner_id = '' returning id`;
      if (!gone[0]) throw new AgentError("הסוכן לא נמצא");
      await (await import("@/lib/mes/print-wake.server")).forgetAgent(id);
      return true;
    });
  });
