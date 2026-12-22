/**
 * A failed print → one incident per PRINTER (the owner 14.12.2026: "למה לא קיבלתי התראה? ... כתוב שהמדפסת כבויה, היא דולקת").
 *
 * Until 14.12 the incident key was per format (print:failed:ql-raster): the office label printer 10.20.30.252 failed at 12:44 and the
 * shipping label printer 10.20.30.251 printed at 12:51 with the same format, which "cleared" the failure. Every later failure of 252 then
 * came back within 24 hours of a system clear, so it opened quietly (rules.ts isFlap) and the owner got nothing all afternoon.
 * Now: key print:failed:<printer id>; only a good print on THE SAME printer clears it; a return opens quietly only when that printer
 * printed in the last hour (a real flap), not for 24 hours. The message names the printer, its address and the computer that sent it,
 * and the fix says what the agents' own network scan (print_agents.discovered, every 10 minutes) sees: the address does not answer and
 * a printer of the same make answers on another address (the address changed: DHCP), or nothing answers (off / off the network).
 */
import type { Sql } from "@/lib/db";
import { incident, incidentClear } from "@/lib/incidents/hook";
import { makeT } from "@/lib/i18n/t";
import type { MessageKey } from "@/lib/i18n/he";

/** a return of a printer failure within this many hours of a good print opens quietly (the printer is flapping) */
export const PRINT_FLAP_HOURS = 1;

export const printFailedKey = (printerId: string) => `print:failed:${printerId}`;

/** the agent's "cannot connect" (netiv-print-agent.ps1 Send-Raw, printer-api.ts) — not paper / driver */
export const isNoConnection = (error: string) => /אין חיבור למדפסת|no connection|could not connect|timed out|ECONNREFUSED|EHOSTUNREACH|ETIMEDOUT/i.test(error);

/** "10.20.30.252:9100" → "10.20.30.252"; win:… → "" */
export const hostOf = (target: string) => {
  const m = /^((?:\d{1,3}\.){3}\d{1,3})(?::\d+)?$/.exec(String(target ?? "").trim());
  return m ? m[1]! : "";
};

export type Seen = { ip: string; model: string; computer: string };
export type ScanVerdict = { kind: "seen" } | { kind: "moved"; ip: string; model: string } | { kind: "gone" } | { kind: "unknown" };

/** the maker, from a model as typed or scanned: "Brother-Office", "Brother - Levana", "Brother QL-820NWB" → "brother" */
const make = (model: string) => (/^[a-z]+/i.exec(String(model ?? "").trim())?.[0] ?? "").toLowerCase();

/**
 * What the agents' last network scan says about a network printer that did not answer. Pure.
 * seen: the address answered the last scan. moved: it did not, and a printer of the same make answers on an address that no printer of
 * the plant uses. gone: nothing of that make answers anywhere. unknown: not a network printer, or no scan at all.
 */
export function scanVerdict(target: string, model: string, seen: readonly Seen[], configured: ReadonlySet<string>): ScanVerdict {
  const ip = hostOf(target);
  if (!ip || !seen.length) return { kind: "unknown" };
  if (seen.some((s) => s.ip === ip)) return { kind: "seen" };
  const want = make(model);
  const other = seen.find((s) => s.ip !== ip && !configured.has(s.ip) && (!want || make(s.model) === want));
  return other ? { kind: "moved", ip: other.ip, model: other.model } : { kind: "gone" };
}

/** every network printer the plant's (own, not a supplier's) agents saw in their last scan */
async function scanOf(sql: Sql, plantId: string): Promise<Seen[]> {
  const rows = await sql<{ computer: string; discovered: string }>`
    select computer, discovered from print_agents where plant_id = ${plantId} and partner_id = '' and last_seen > now() - interval '1 hour'
  `;
  const out: Seen[] = [];
  for (const r of rows) {
    let list: unknown = [];
    try {
      list = JSON.parse(r.discovered || "[]");
    } catch {
      continue;
    }
    for (const d of Array.isArray(list) ? list : []) {
      const ip = hostOf(String((d as { target?: unknown })?.target ?? ""));
      if (ip) out.push({ ip, model: String((d as { model?: unknown })?.model ?? ""), computer: r.computer });
    }
  }
  return out;
}

const t = () => {
  const { t: tt } = makeT("he");
  return (key: string, vars?: Record<string, string | number>) => tt(key as MessageKey, vars);
};

const origin = () => (process.env.SITE_URL?.trim() || "https://gold-mes.vercel.app").replace(/\/+$/, "");

export type PrintFailure = { plantId: string; jobId: string; error: string; agentId: string; computer: string; format: string };

/** one failed print → the printer's incident (never throws: the result is recorded whatever happens here) */
export async function reportPrintFailure(sql: Sql, f: PrintFailure): Promise<void> {
  try {
    const p = (
      await sql<{ id: string; name: string; target: string; model: string }>`
        select pr.id, pr.name, coalesce(nullif(j.target, ''), pr.queue_name) as target, coalesce(pr.model, '') as model
        from print_jobs j join printers pr on pr.id = j.printer_id where j.id = ${f.jobId} and j.plant_id = ${f.plantId}
      `
    )[0];
    const tt = t();
    const links = { printers: `${origin()}/manage?tab=printers`, queue: `${origin()}/manage?tab=prints` };
    if (!p) {
      await incident({ plantId: f.plantId, area: "print", kind: "print-failed", severity: "high", key: `print:failed:${f.format || "print"}`, message: tt("inc.print.failedNoPrinter", { error: f.error }), detail: { format: f.format, agent: f.agentId }, fixHint: tt("inc.print.fix.other", { ...links }) }, { sql });
      return;
    }
    let fixHint: string;
    let verdict: ScanVerdict = { kind: "unknown" };
    const ip = hostOf(p.target);
    if (isNoConnection(f.error) && ip) {
      const configured = new Set(
        (await sql<{ q: string }>`select queue_name as q from printers where plant_id = ${f.plantId} and active = true`).map((r) => hostOf(r.q)).filter(Boolean),
      );
      verdict = scanVerdict(p.target, p.model, await scanOf(sql, f.plantId), configured);
      const vars = { name: p.name, ip, ...links };
      fixHint =
        verdict.kind === "moved"
          ? tt("inc.print.fix.moved", { ...vars, newIp: verdict.ip, model: verdict.model || p.model })
          : verdict.kind === "seen"
            ? tt("inc.print.fix.seen", vars)
            : tt("inc.print.fix.offline", vars);
    } else fixHint = tt("inc.print.fix.other", { ...links });
    await incident(
      {
        plantId: f.plantId,
        area: "print",
        kind: "print-failed",
        severity: "high",
        key: printFailedKey(p.id),
        message: tt("inc.print.failed", { name: p.name, target: p.target, computer: f.computer || "-", error: f.error }),
        detail: { printer: p.id, target: p.target, format: f.format, agent: f.agentId, computer: f.computer, scan: verdict },
        fixHint,
        flapHours: PRINT_FLAP_HOURS,
      },
      { sql },
    );
  } catch (e) {
    console.error(`[print-incident] ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`);
  }
}

/** a good print clears only that printer's incident (and the old per-format key, for rows opened before 14.12) */
export async function clearPrintFailure(sql: Sql, plantId: string, jobId: string, format: string): Promise<void> {
  const printerId = (await sql<{ printer_id: string }>`select printer_id from print_jobs where id = ${jobId} and plant_id = ${plantId}`)[0]?.printer_id;
  if (printerId) await incidentClear(plantId, printFailedKey(printerId), "a later print on this printer worked");
  await incidentClear(plantId, `print:failed:${format || "print"}`, "a later print of this kind worked");
}
