/**
 * The worker's hours report (the owner 9.12.2026 via the CTO; owner and administration only, every statement bound to the plant):
 * - the Excel book (rules/xlsx.ts): a summary sheet (worker, department, days, hours, breaks, alerts) and a sheet per worker with every
 *   in / out pair, Hebrew headers, print-ready. From the export screen for its date range, and from the worker's page for the month;
 * - the PDF (report-pdf.server.ts, A4, right to left): the name, the employee number, the period, every day with its pairs, the totals;
 * - sending it to the worker: WhatsApp through the notify path (a send_file job in meal_wa_jobs with the PDF in the Blob store, the
 *   notify module's own switches and test mode) or e-mail from the plant's mailbox (sendPlantMail), and printing. The destination is
 *   only what GOLD FLOW holds: members.phone / members.contact_email, entered by a manager or by the worker when registering the phone,
 *   never imported from Adkanit. No destination → a clear error, nothing sent.
 * - every send and print is logged in attendance_report_sends (who, when, to where — masked). The same report (same days and numbers) to
 *   the same destination goes out once: a repeated press, or two managers at once, find the row and send nothing.
 * server-only.
 */
import type { Sql } from "@/lib/db";
import { MesError, type Member } from "@/lib/mes/api/core";
import { makeT, loadBook } from "@/lib/i18n/t";
import type { MessageKey } from "@/lib/i18n/he";
import { fmtTime, israelYmd, ymdShown } from "@/lib/mes/rules/dates";
import { maskedPhone, phoneTail, waChat, waMobile } from "@/lib/mes/rules/wa-sign";
import { fmtMin } from "@/modules/attendance/rules/alerts";
import { xlsxBook, type XCell, type XSheet } from "@/modules/attendance/rules/xlsx";
import type { HoursData } from "@/modules/attendance/server/hours.server";
import { ntfIdem } from "@/modules/notify/rules/notify";

type T = ReturnType<typeof makeT>["t"];
async function heT(): Promise<T> {
  await loadBook("he");
  return makeT("he").t;
}

// ---------------------------------------------------------------- the report of one worker

export type ReportPair = { in: string; out: string; minutes: string };
export type ReportDay = { date: string; dow: number; pairs: ReportPair[]; worked: string; breaks: string; alerts: string[] };
export type WorkerReport = {
  plantName: string;
  userId: string;
  name: string;
  empNo: number | null;
  cardNo: number | null;
  from: string;
  to: string;
  days: ReportDay[];
  totals: { days: number; worked: string; breaks: string; workedMin: number; breakMin: number; openAlerts: number };
};

const dowOf = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();
export const dmy = (ymd: string) => `${ymdShown(ymd)}`;

/** only this worker's days in [from, to]: the punches of anyone else never reach the report */
export function workerReport(d: HoursData, userId: string, from: string, to: string, plantName: string): WorkerReport | null {
  const w = d.workers.find((x) => x.userId === userId);
  if (!w) return null;
  const mine = d.days.filter((x) => x.userId === userId && x.date >= from && x.date <= to && x.punches > 0).sort((a, b) => a.date.localeCompare(b.date));
  const days: ReportDay[] = mine.map((x) => ({
    date: x.date,
    dow: dowOf(x.date),
    pairs: x.pairs.map((p) => ({ in: p.in ? fmtTime(p.in) : "", out: p.out ? fmtTime(p.out) : "", minutes: p.minutes === null ? "" : fmtMin(p.minutes) })),
    worked: x.workedMin ? fmtMin(x.workedMin) : "",
    breaks: x.breakMin ? fmtMin(x.breakMin) : "",
    alerts: x.alerts.filter((a) => !a.acked).map((a) => a.kind),
  }));
  const workedMin = mine.reduce((s, x) => s + x.workedMin, 0);
  const breakMin = mine.reduce((s, x) => s + x.breakMin, 0);
  return {
    plantName,
    userId,
    name: w.name,
    empNo: w.empNo,
    cardNo: w.cardNo,
    from,
    to,
    days,
    totals: { days: days.length, worked: fmtMin(workedMin), breaks: fmtMin(breakMin), workedMin, breakMin, openAlerts: days.reduce((s, x) => s + x.alerts.length, 0) },
  };
}

// ---------------------------------------------------------------- Excel

/** the summary sheet and one sheet per worker; userIds: only these (the worker's page), else every worker with punches in the range */
export async function hoursXlsx(d: HoursData, from: string, to: string, plantName: string, userIds: string[] | null): Promise<Uint8Array> {
  const t = await heT();
  const reports = d.workers
    .filter((w) => (userIds ? userIds.includes(w.userId) : true))
    .map((w) => workerReport(d, w.userId, from, to, plantName)!)
    .filter((r) => r && (userIds || r.days.length));
  const period = t("att.rep.period", { from: dmy(from), to: dmy(to) });
  const alertsText = (kinds: string[]) => [...new Set(kinds)].map((k) => t(`att.alert.${k}` as MessageKey)).join(", ");
  const summary: XSheet = {
    name: t("att.rep.summary"),
    title: [plantName, `${t("att.rep.title")} · ${period}`],
    head: [t("att.rep.worker"), t("att.rep.dept"), t("att.empNo"), t("att.cardNo"), t("att.rep.days"), t("att.rep.worked"), t("att.rep.breaks"), t("att.rep.alerts")],
    rows: reports.map((r) => [r.name, "", r.empNo, r.cardNo, r.totals.days, r.totals.worked, r.totals.breaks, r.totals.openAlerts]),
    foot: [
      { v: t("att.rep.total"), bold: true },
      "",
      "",
      "",
      reports.reduce((s, r) => s + r.totals.days, 0),
      fmtMin(reports.reduce((s, r) => s + r.totals.workedMin, 0)),
      fmtMin(reports.reduce((s, r) => s + r.totals.breakMin, 0)),
      reports.reduce((s, r) => s + r.totals.openAlerts, 0),
    ],
    widths: [24, 14, 12, 12, 8, 10, 10, 10],
  };
  const sheets: XSheet[] = reports.map((r) => {
    const rows: XCell[][] = [];
    for (const day of r.days) {
      const pairs = day.pairs.length ? day.pairs : [{ in: "", out: "", minutes: "" }];
      pairs.forEach((p, i) =>
        rows.push(
          i === 0
            ? [dmy(day.date), t(`att.h.dow${day.dow}` as MessageKey), p.in, p.out, p.minutes, day.worked, day.breaks, alertsText(day.alerts)]
            : ["", "", p.in, p.out, p.minutes, "", "", ""],
        ),
      );
    }
    return {
      name: r.name || r.userId,
      title: [r.name, [r.empNo ? `${t("att.empNo")} ${r.empNo}` : "", period].filter(Boolean).join(" · ")],
      head: [t("att.rep.date"), t("att.rep.dow"), t("att.rep.in"), t("att.rep.out"), t("att.rep.pair"), t("att.rep.worked"), t("att.rep.breaks"), t("att.rep.alerts")],
      rows,
      foot: [{ v: t("att.rep.total"), bold: true }, "", "", "", "", r.totals.worked, r.totals.breaks, r.totals.openAlerts || ""],
      widths: [12, 6, 9, 9, 9, 10, 10, 28],
    };
  });
  return xlsxBook([summary, ...sheets]);
}

export async function hoursPdf(r: WorkerReport): Promise<Uint8Array> {
  const t = await heT();
  const { reportPdf } = await import("@/modules/attendance/server/report-pdf.server");
  return reportPdf(r, t);
}

export const reportFileName = (r: WorkerReport, ext: "pdf" | "xlsx") => `hours-${r.empNo ?? r.userId.slice(0, 8)}-${r.from}-${r.to}.${ext}`;

// ---------------------------------------------------------------- destinations

export type Channel = "whatsapp" | "email";
const EMAIL = /^[^\s@]{1,64}@[^\s@]+\.[^\s@]{2,}$/;
export const emailOk = (v: string) => EMAIL.test(v);
export function maskEmail(v: string): string {
  const [name = "", domain = ""] = v.split("@");
  return `${name.slice(0, 1)}•••@${domain}`;
}

type Contact = { user_id: string; display_name: string; phone: string; contact_email: string };
async function contacts(sql: Sql, plantId: string, userIds: string[]): Promise<Map<string, Contact>> {
  if (!userIds.length) return new Map();
  const r = await sql<Contact>`
    select user_id, display_name, phone, contact_email from members where plant_id = ${plantId} and user_id = any(${userIds})
  `;
  return new Map(r.map((x) => [x.user_id, x]));
}

/** the raw destination (for the send) and the masked one (for the screen and the log); '' when GOLD FLOW has none */
function destOf(c: Contact | undefined, channel: Channel): { to: string; masked: string } {
  if (!c) return { to: "", masked: "" };
  if (channel === "whatsapp") {
    const m = waMobile(c.phone);
    return m ? { to: m, masked: maskedPhone(phoneTail(m)) } : { to: "", masked: "" };
  }
  const e = c.contact_email.trim().toLowerCase();
  return emailOk(e) ? { to: e, masked: maskEmail(e) } : { to: "", masked: "" };
}

export type ReportTarget = { userId: string; name: string; dest: string };

/** what the confirm dialog shows before a send: each worker and where it goes (masked), '' = nowhere to send */
export async function reportTargets(sql: Sql, plantId: string, userIds: string[], channel: Channel): Promise<ReportTarget[]> {
  const c = await contacts(sql, plantId, userIds);
  return userIds.filter((u) => c.has(u)).map((u) => ({ userId: u, name: c.get(u)!.display_name, dest: destOf(c.get(u), channel).masked }));
}

// ---------------------------------------------------------------- sending

export type SendState = "sent" | "dry" | "duplicate" | "noDest" | "notFound" | "failed";
export type SendResult = { userId: string; name: string; dest: string; state: SendState; error?: string };
type Env = Record<string, string | undefined>;

async function sha16(s: string): Promise<string> {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(h)].slice(0, 8).map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** WhatsApp is the notify module's path: its server switch, the module on, the plant's notify settings; its test mode is kept */
async function waOpen(sql: Sql, plantId: string, env: Env): Promise<{ open: false } | { open: true; dryRun: boolean }> {
  const { notifyServerOn, plantSettings } = await import("@/modules/notify/server/notify.server");
  const { plantHasModule } = await import("@/lib/mes/api/core");
  if (!notifyServerOn(env) || !(await plantHasModule(plantId, "notify", sql))) return { open: false };
  const s = await plantSettings(sql, plantId);
  return s.enabled ? { open: true, dryRun: s.dryRun } : { open: false };
}

/** a send still 'sending' after this long died half way (the function stopped): it may be claimed again (audit 10.12 #18) */
export const STUCK_SENDING_MIN = 10;

/**
 * claims the send in the log: a new row, a failed one tried again, or one stuck in 'sending' for STUCK_SENDING_MIN (the function died
 * mid-send, and the row used to block this report for good). Nothing returned = this very report already went (or is going right now)
 * to this destination: nothing is sent
 */
async function claim(sql: Sql, m: Member, r: WorkerReport, channel: Channel, masked: string, idem: string): Promise<string | null> {
  const id = crypto.randomUUID();
  const row = await sql<{ id: string }>`
    insert into attendance_report_sends (id, plant_id, user_id, period_from, period_to, channel, dest_masked, idem, status, by_user, by_name)
    values (${id}, ${m.plantId}, ${r.userId}, ${r.from}, ${r.to}, ${channel}, ${masked}, ${idem}, 'sending', ${m.userId}, ${m.displayName})
    on conflict (plant_id, idem) do update set status = 'sending', attempts = attendance_report_sends.attempts + 1, error = '',
      by_user = excluded.by_user, by_name = excluded.by_name, updated_at = now()
    where attendance_report_sends.status = 'failed'
      or (attendance_report_sends.status = 'sending' and attendance_report_sends.updated_at < now() - make_interval(mins => ${STUCK_SENDING_MIN}))
    returning id
  `;
  return row[0]?.id ?? null;
}

const finish = (sql: Sql, plantId: string, id: string, status: "sent" | "dry" | "failed", error = "", waJob: string | null = null) =>
  sql`update attendance_report_sends set status = ${status}, error = ${error.slice(0, 300)}, wa_job_id = coalesce(${waJob}, wa_job_id), updated_at = now() where id = ${id} and plant_id = ${plantId}`;

/**
 * sends each worker their own report. The gate of the channel is checked first (WhatsApp off / no mailbox → an error, nothing logged);
 * then per worker: no destination → noDest; the same report already sent → duplicate; else the send, logged
 */
export async function sendReports(
  sql: Sql,
  m: Member,
  d: HoursData,
  input: { userIds: string[]; from: string; to: string; channel: Channel },
  env: Env = process.env,
): Promise<SendResult[]> {
  const t = await heT();
  let wa: { open: true; dryRun: boolean } | null = null;
  if (input.channel === "whatsapp") {
    const g = await waOpen(sql, m.plantId, env);
    if (!g.open) throw new MesError("שליחה בוואטסאפ כבויה במפעל (ניהול ← התראות וואטסאפ)");
    const { blobReady } = await import("@/lib/mes/files/blob.server");
    if (!blobReady()) throw new MesError("אין אחסון קבצים לשליחת ה־PDF בוואטסאפ");
    wa = g;
  } else {
    const { canSendPlantMail } = await import("@/lib/mes/mail/send.server");
    if (!(await canSendPlantMail(m.plantId))) throw new MesError("אין תיבת מייל מחוברת לשליחה (ניהול ← תיבת הזמנות)");
  }
  const c = await contacts(sql, m.plantId, input.userIds);
  const out: SendResult[] = [];
  for (const userId of input.userIds) {
    const contact = c.get(userId);
    const r = contact ? workerReport(d, userId, input.from, input.to, m.plantName) : null;
    if (!contact || !r) {
      out.push({ userId, name: contact?.display_name ?? "", dest: "", state: "notFound" });
      continue;
    }
    const dest = destOf(contact, input.channel);
    if (!dest.to) {
      out.push({ userId, name: r.name, dest: "", state: "noDest" });
      continue;
    }
    const idem = `${input.channel}:${userId}:${r.from}:${r.to}:${await sha16(JSON.stringify({ d: r.days, t: r.totals, to: dest.to }))}`;
    const id = await claim(sql, m, r, input.channel, dest.masked, idem);
    if (!id) {
      out.push({ userId, name: r.name, dest: dest.masked, state: "duplicate" });
      continue;
    }
    const period = t("att.rep.period", { from: dmy(r.from), to: dmy(r.to) });
    try {
      const pdf = await hoursPdf(r);
      if (wa) {
        const { saveBytes } = await import("@/lib/mes/files/blob.server");
        const ref = await saveBytes(m.plantId, "attendance-report", Buffer.from(pdf), "application/pdf");
        if (!ref) throw new Error("file storage");
        const job = crypto.randomUUID();
        await sql`
          insert into meal_wa_jobs (id, plant_id, kind, chat, body, file_kind, file_ref, idem, dry_run, created_at)
          values (${job}, ${m.plantId}, 'send_file', ${waChat(dest.to)}, ${t("att.rep.waBody", { plant: m.plantName, period })}, 'hours_pdf', ${ref}, ${ntfIdem(`att:rep:${idem}`)}, ${wa.dryRun}, now())
          on conflict (plant_id, idem) do nothing
        `;
        await finish(sql, m.plantId, id, wa.dryRun ? "dry" : "sent", "", job);
        out.push({ userId, name: r.name, dest: dest.masked, state: wa.dryRun ? "dry" : "sent" });
      } else {
        const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
        const subject = t("att.rep.mailSubject", { plant: m.plantName, period });
        const text = t("att.rep.mailBody", { name: r.name, period, plant: m.plantName });
        const { rejected } = await sendPlantMail(m.plantId, {
          to: [dest.to],
          subject,
          text,
          html: `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:14px">${text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/\n/g, "<br>")}</div>`,
          fromName: m.plantName,
          attachments: [{ filename: reportFileName(r, "pdf"), content: Buffer.from(pdf), contentType: "application/pdf" }],
        });
        if (rejected.length) throw new Error("rejected");
        await finish(sql, m.plantId, id, "sent");
        out.push({ userId, name: r.name, dest: dest.masked, state: "sent" });
      }
    } catch (e) {
      const why = (e instanceof Error ? e.message : String(e)) || "error";
      await finish(sql, m.plantId, id, "failed", why);
      out.push({ userId, name: r.name, dest: dest.masked, state: "failed", error: why.slice(0, 120) });
    }
  }
  return out;
}

/** printing is logged too (who printed whose report, when) */
export async function logPrint(sql: Sql, m: Member, r: WorkerReport): Promise<void> {
  await sql`
    insert into attendance_report_sends (id, plant_id, user_id, period_from, period_to, channel, dest_masked, idem, status, by_user, by_name)
    values (${crypto.randomUUID()}, ${m.plantId}, ${r.userId}, ${r.from}, ${r.to}, 'print', '', ${`print:${crypto.randomUUID()}`}, 'printed', ${m.userId}, ${m.displayName})
  `;
}

export type SendLogRow = { channel: string; dest: string; status: string; by: string; at: string; from: string; to: string };

export async function sendLog(sql: Sql, plantId: string, userId: string): Promise<SendLogRow[]> {
  const r = await sql<{ channel: string; dest_masked: string; status: string; by_name: string; updated_at: Date | string; period_from: Date | string; period_to: Date | string }>`
    select channel, dest_masked, status, by_name, updated_at, period_from::text as period_from, period_to::text as period_to from attendance_report_sends
    where plant_id = ${plantId} and user_id = ${userId} order by updated_at desc limit 20
  `;
  // the columns are read ::text; a Date (a driver that parses dates anyway) is read as the Israeli day — rules/dates (suspects.test.ts)
  const ymd = (v: Date | string) => (v instanceof Date ? israelYmd(v) : String(v).slice(0, 10));
  return r.map((x) => ({ channel: x.channel, dest: x.dest_masked, status: x.status, by: x.by_name, at: new Date(x.updated_at).toISOString(), from: ymd(x.period_from), to: ymd(x.period_to) }));
}

// ---------------------------------------------------------------- the worker's contact (entered in GOLD FLOW, never imported)

/** a manager sets the worker's phone and e-mail for the report; '' clears it. Bound to the plant */
export async function setWorkerContact(sql: Sql, plantId: string, input: { userId: string; phone: string; email: string }): Promise<void> {
  const phone = input.phone.trim();
  const email = input.email.trim().toLowerCase();
  if (phone && !waMobile(phone)) throw new MesError("מספר נייד לא תקין (05X…)");
  if (email && !emailOk(email)) throw new MesError("כתובת מייל לא תקינה");
  const r = await sql<{ user_id: string }>`
    update members set phone = ${phone}, contact_email = ${email} where user_id = ${input.userId} and plant_id = ${plantId} returning user_id
  `;
  if (!r[0]) throw new MesError("העובד לא נמצא במפעל");
}
