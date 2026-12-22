/**
 * POST /api/server/lumen-punches (GOLD FLOW Server, module `lumen`, the owner 15.12.2026): the Lumen clock's punches of the last days, as the
 * server read them from the clock. The site adds only what it is missing (rules/lumen-fill.ts), as a manual punch with the reason
 * "השלמה משעון לומן" by `lumen`, the Adkanit card frozen, and an `add` row in attendance_fixes, like a manager's.
 *
 * • Watch first: until a manager turns on "השלמה משעון לומן" on the hours settings (`lumenLive`, in the `triggers` jsonb, no migration),
 *   nothing is written and the answer only says how many punches would be added. The server's state shows those counts.
 * • One pass at a time per plant (an advisory lock inside the transaction), so GOLD SERVER and MAIN SERVER sending the same punches add
 *   each one once.
 * • Only workers who punch in GOLD FLOW (punch_source goldflow); others keep Lumen as their source and are counted as unknown.
 */
import type { Sql } from "@/lib/db";
import { withTransaction } from "@/lib/db";
import { FILL_DAYS, LUMEN_BY, LUMEN_REASON, lumenFill, type KnownPunch, type LumenFill, type LumenPunch, type LumenServerState } from "@/modules/attendance/rules/lumen-fill";
import type { Direction } from "@/modules/attendance/rules/punch";
import { hoursSettings } from "@/modules/attendance/server/hours.server";

export const LUMEN_PUNCHES_MAX = 1000;

export type LumenAnswer = { ok: true; mode: "watch" | "live"; received: number; added: number; wouldAdd: number; existing: number; unknown: number; noDirection: number; outOfRange: number };

/** the body as sent, cleaned: up to LUMEN_PUNCHES_MAX punches of {user, at, dir} strings; null when it is not one */
export function cleanLumenBody(body: unknown): LumenPunch[] | null {
  const b = body as { punches?: unknown } | null;
  if (!b || !Array.isArray(b.punches) || b.punches.length > LUMEN_PUNCHES_MAX) return null;
  return b.punches
    .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
    .map((p) => ({ user: String(p.user ?? "").slice(0, 24), at: String(p.at ?? "").slice(0, 19), dir: String(p.dir ?? "").slice(0, 3) }));
}

export async function lumenPunches(plantId: string, punches: LumenPunch[], now: Date): Promise<LumenAnswer> {
  return withTransaction(async (tx: Sql) => {
    await tx`select pg_advisory_xact_lock(hashtext(${`lumen:${plantId}`}))`;
    const settings = await hoursSettings(tx, plantId);
    const members = await tx<{ user_id: string; adkanit_card_no: number | null; adkanit_emp_no: number | null }>`
      select user_id, adkanit_card_no, adkanit_emp_no from members where plant_id = ${plantId} and punch_source = 'goldflow'
    `;
    const since = new Date(now.getTime() - (FILL_DAYS + 2) * 86_400_000).toISOString();
    const events = await tx<{ user_id: string; at: string; direction: Direction; cur_at: string; cur_dir: Direction }>`
      select user_id, to_json(at)#>>'{}' as at, direction, to_json(cur_at)#>>'{}' as cur_at, cur_dir from attendance_events
      where plant_id = ${plantId} and (at > ${since}::timestamptz or cur_at > ${since}::timestamptz)
    `;
    // the original and the current time of every punch, deleted ones included
    const known: KnownPunch[] = events.flatMap((e) => [
      { userId: e.user_id, atMs: new Date(e.at).getTime(), dir: e.direction },
      { userId: e.user_id, atMs: new Date(e.cur_at).getTime(), dir: e.cur_dir },
    ]);
    const fill: LumenFill = lumenFill(
      punches,
      members.map((m) => ({ userId: m.user_id, cardNo: m.adkanit_card_no === null ? null : Number(m.adkanit_card_no), empNo: m.adkanit_emp_no === null ? null : Number(m.adkanit_emp_no) })),
      known,
      now.getTime(),
    );
    const live = settings.lumenLive;
    if (live)
      for (const a of fill.add) {
        const id = crypto.randomUUID();
        const at = new Date(a.atMs).toISOString();
        await tx`
          insert into attendance_events (id, plant_id, user_id, direction, at, source, created_by, reason, cur_at, cur_dir, card_no)
          values (${id}, ${plantId}, ${a.userId}, ${a.dir}, ${at}, 'manual', ${LUMEN_BY}, ${LUMEN_REASON}, ${at}, ${a.dir}, ${a.cardNo})
        `;
        await tx`
          insert into attendance_fixes (plant_id, event_id, kind, before, after, reason, by_user, at)
          values (${plantId}, ${id}, 'add', null, ${JSON.stringify({ at, direction: a.dir })}::jsonb, ${LUMEN_REASON}, ${LUMEN_BY}, ${now.toISOString()})
        `;
      }
    return {
      ok: true,
      mode: live ? "live" : "watch",
      received: punches.length,
      added: live ? fill.add.length : 0,
      wouldAdd: live ? 0 : fill.add.length,
      existing: fill.existing,
      unknown: fill.unknown,
      noDirection: fill.noDirection,
      outOfRange: fill.outOfRange,
    };
  });
}

/** what each server's Lumen bridge last said (its hello facts), for the line under "השלמה משעון לומן" on the hours settings */
export type LumenStatus = LumenServerState;

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : 0);
const text = (v: unknown, max = 120): string => (typeof v === "string" ? v.slice(0, max) : "");

export async function lumenStatus(sql: Sql, plantId: string): Promise<LumenStatus[]> {
  const rows = await sql<{ computer: string; lumen: Record<string, unknown> | string | null; hello_at: string | null }>`
    select computer, status->'modules'->'lumen' as lumen, to_json(last_hello_at)#>>'{}' as hello_at from servers
    where plant_id = ${plantId} and kind = 'plant' and revoked_at is null and modules ? 'lumen'
    order by ring = 'first' desc, paired_at, id
  `;
  return rows.map((r) => {
    const f = (typeof r.lumen === "string" ? JSON.parse(r.lumen) : (r.lumen ?? {})) as Record<string, unknown>;
    return {
      computer: r.computer,
      state: text(f.state, 24),
      helloAt: r.hello_at ? new Date(r.hello_at).toISOString() : null,
      lastPassAt: text(f.lastPassAt, 40),
      mode: text(f.mode, 8),
      wouldAdd: num(f.wouldAdd),
      added: num(f.added),
      unknown: num(f.unknown),
      why: text(f.why),
    };
  });
}
