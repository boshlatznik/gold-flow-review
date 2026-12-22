/**
 * WhatsApp notifications to managers — the server side (docs/specs/whatsapp-notify.md; rules in ../rules/notify.ts).
 *
 * `notifyTick(now)` runs with the meals tick every 5 minutes (/api/control/meals-tick). Without NOTIFY_WA_ENABLED=true it returns
 * at once, without opening the database. For each plant whose module `notify` is on AND whose owner switched sending on:
 *   1. the sources: the ops center's open items and red tiles (the same as /ops) → events (one per problem, dedupe_key);
 *   2. who is due what (primary, escalation, reminder, back to normal), quiet hours and the hour's limit → WhatsApp jobs;
 *   3. the daily summary on workdays at the plant's hour;
 *   4. replies: a `read` job on each recipient's 1:1 chat while a request is open there; the read comes back through the meals relay
 *      (relay.server.ts calls `onNotifyRead`), and only a message from the recipient's own number is acted on.
 * The transport is the meals WhatsApp queue (meal_wa_jobs, idem ntf:<send id>), so the worker on the plant's computers is unchanged.
 * Messages go only to members of the plant chosen in notify_recipients, to members.phone. Nothing here sends mail or writes elsewhere.
 */
import type { Sql } from "@/lib/db";
import { getSql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";
import { israelYmd, israelInstant, minuteInIsrael } from "@/lib/mes/rules/dates";
import { loadBook, makeT } from "@/lib/i18n/t";
import { isLang, type Lang } from "@/lib/i18n/types";
import type { MessageKey } from "@/lib/i18n/he";
import { israeliMobile } from "@/modules/meals/rules/relay-watch";
import { lateJobs, opsItems, opsRaw, type LateJobs } from "@/modules/ops_center/server/ops-center.server";
import { buildTiles } from "@/modules/ops_center/rules/ops-center";
import {
  APPROVAL_KINDS,
  applyLimits,
  categoryOfKind,
  dailyMessage,
  lateFacts,
  DEFAULT_CATEGORIES,
  digestDue,
  digestMessage,
  dueMessages,
  eventMessage,
  FAULT_KINDS,
  newCode,
  ntfIdem,
  parseReply,
  phoneTail,
  pickEvent,
  READ_AFTER_MINUTES,
  reconcile,
  senderIsRecipient,
  testMessage,
  TEST_EXPIRE_MINUTES,
  type Candidate,
  type Category,
  type CategorySettings,
  type EventText,
  type Level,
  type NotifyKind,
  type Observation,
  type Phase,
  type Texts,
} from "@/modules/notify/rules/notify";

export const notifyServerOn = (env: Record<string, string | undefined> = process.env) => env.NOTIFY_WA_ENABLED?.trim() === "true";
export const siteOrigin = () => (process.env.SITE_URL?.trim() || "https://gold-mes.vercel.app").replace(/\/+$/, "");

/** tiles whose red is not sent by WhatsApp: the meals tile is the WhatsApp worker itself (its outage already goes by mail) */
const NO_TILE = new Set(["meals"]);

// ───────────── settings ─────────────

export type PlantSettings = { enabled: boolean; dryRun: boolean; dailyCap: number; digestAt: string };

export async function plantSettings(sql: Sql, plantId: string): Promise<PlantSettings> {
  const r = (await sql<{ enabled: boolean; dry_run: boolean; daily_cap: number; digest_at: string }>`select enabled, dry_run, daily_cap, digest_at from notify_settings where plant_id = ${plantId}`)[0];
  return r ? { enabled: r.enabled, dryRun: r.dry_run, dailyCap: r.daily_cap, digestAt: r.digest_at } : { enabled: false, dryRun: true, dailyCap: 150, digestAt: "07:30" };
}

export async function categorySettings(sql: Sql, plantId: string): Promise<Record<Category, CategorySettings>> {
  const rows = await sql<{ category: Category; quiet_from: string; quiet_to: string; quiet_weekend: boolean; per_hour: number; escalate_after_min: number; remind_after_min: number }>`
    select category, quiet_from, quiet_to, quiet_weekend, per_hour, escalate_after_min, remind_after_min from notify_categories where plant_id = ${plantId}
  `;
  const out = { ...DEFAULT_CATEGORIES };
  for (const r of rows)
    out[r.category] = { category: r.category, quietFrom: r.quiet_from, quietTo: r.quiet_to, quietWeekend: r.quiet_weekend, perHour: r.per_hour, escalateAfterMin: r.escalate_after_min, remindAfterMin: r.remind_after_min };
  return out;
}

export type Person = { userId: string; name: string; phone: string | null; lang: Lang; optedOut: boolean };

/** the plant's members with their notification phone and language. Only members of THIS plant, ever */
export async function people(sql: Sql, plantId: string): Promise<Map<string, Person>> {
  const rows = await sql<{ user_id: string; name: string; phone: string; lang: string; my_lang: string | null; opted_out_at: string | null }>`
    select m.user_id, m.display_name as name, m.phone, m.lang, n.lang as my_lang, to_json(n.opted_out_at)#>>'{}' as opted_out_at
    from members m left join notify_members n on n.plant_id = m.plant_id and n.user_id = m.user_id
    where m.plant_id = ${plantId}
  `;
  return new Map(
    rows.map((r) => {
      const l = r.my_lang || r.lang;
      return [r.user_id, { userId: r.user_id, name: r.name, phone: israeliMobile(r.phone), lang: isLang(l) ? l : "he", optedOut: Boolean(r.opted_out_at) }];
    }),
  );
}

export type RecipientRow = { userId: string; category: Category; level: Level; kinds: string[] };

export async function recipients(sql: Sql, plantId: string): Promise<RecipientRow[]> {
  const rows = await sql<{ user_id: string; category: Category; level: Level; kinds: string[] | string }>`
    select r.user_id, r.category, r.level, r.kinds from notify_recipients r join members m on m.user_id = r.user_id and m.plant_id = r.plant_id
    where r.plant_id = ${plantId}
  `;
  return rows.map((r) => ({ userId: r.user_id, category: r.category, level: r.level, kinds: pgArray(r.kinds) }));
}

const pgArray = (v: string[] | string | null): string[] =>
  Array.isArray(v) ? v : typeof v === "string" && v.startsWith("{") ? v.slice(1, -1).split(",").filter(Boolean).map((x) => x.replace(/^"|"$/g, "")) : [];

// ───────────── texts in the recipient's language ─────────────

async function textsFor(lang: Lang): Promise<Texts> {
  await loadBook(lang);
  const { t } = makeT(lang);
  return (key, vars) => t(key as MessageKey, vars);
}

const hmNow = (now: Date) => {
  const m = minuteInIsrael(now);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

// ───────────── queueing a WhatsApp job ─────────────

/** One send_text job in the meals WhatsApp queue. idem ntf:<send id>: a retry of the tick finds it and never sends twice */
async function queueText(sql: Sql, plantId: string, sendId: string, phone972: string, body: string, dryRun: boolean, now: Date): Promise<string> {
  const id = crypto.randomUUID();
  await sql`
    insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at)
    values (${id}, ${plantId}, 'send_text', ${`${phone972}@c.us`}, ${body}, ${ntfIdem(sendId)}, ${dryRun}, ${now.toISOString()}::timestamptz)
  `;
  return id;
}

const firstLine = (body: string) => body.split("\n").find((l) => l.trim() && !l.startsWith("🔔"))?.slice(0, 160) ?? "";

/** a message for one person: the job + its log row. dry_run in test mode */
async function sendTo(sql: Sql, plantId: string, p: Person, body: string, row: { kind: "event" | "digest" | "daily" | "test" | "reply"; eventId?: string | null; phase?: string; category?: string }, s: PlantSettings, now: Date, forceReal = false): Promise<string> {
  const sendId = crypto.randomUUID();
  const dry = forceReal ? false : s.dryRun;
  const job = await queueText(sql, plantId, sendId, p.phone!, body, dry, now);
  await sql`
    insert into notify_sends (id, plant_id, event_id, user_id, kind, phase, category, lang, chat_tail, wa_job_id, status, first_line, created_at)
    values (${sendId}, ${plantId}, ${row.eventId ?? null}, ${p.userId}, ${row.kind}, ${row.phase ?? ""}, ${row.category ?? ""}, ${p.lang}, ${phoneTail(p.phone!)}, ${job}, ${dry ? "dry_run" : "queued"}, ${firstLine(body)}, ${now.toISOString()}::timestamptz)
  `;
  return sendId;
}

// ───────────── sources → events ─────────────

/** What the sources report open now: the ops center's items of a notified kind, and red tiles */
export async function observe(sql: Sql, plantId: string, now: Date): Promise<Observation[]> {
  const kinds = new Set<string>([...FAULT_KINDS, ...APPROVAL_KINDS]);
  const items = (await opsItems(sql, plantId, now, null)).filter((i) => kinds.has(i.kind));
  const out: Observation[] = items.map((i) => ({ kind: i.kind as NotifyKind, label: i.label, href: i.href, ageMin: i.ageMin }));
  const tiles = buildTiles(await opsRaw(sql, plantId, now, null), now);
  for (const tl of tiles) if (tl.level === "bad" && !NO_TILE.has(tl.id)) out.push({ kind: "tileRed", label: tl.id, href: `/ops#${tl.id}`, ageMin: tl.ageMin });
  return out;
}

type EventRow = { id: string; category: Category; kind: NotifyKind; dedupe_key: string; label: string; href: string; age_min: number | null; code: string; state: "open" | "resolved"; opened_at: string; resolved_at: string | null; answered_at: string | null; answered_by: string };

const eventRows = (sql: Sql, plantId: string, now: Date) => sql<EventRow>`
  select id, category, kind, dedupe_key, label, href, age_min, code, state, to_json(opened_at)#>>'{}' as opened_at, to_json(resolved_at)#>>'{}' as resolved_at,
         to_json(answered_at)#>>'{}' as answered_at, answered_by
  from notify_events
  where plant_id = ${plantId} and (state = 'open' or resolved_at > ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz)
`;

/** observations against the events: open new ones, touch the seen, reopen a quick return, resolve the gone */
export async function syncEvents(sql: Sql, plantId: string, obs: Observation[], now: Date): Promise<void> {
  const events = await eventRows(sql, plantId, now);
  const r = reconcile(obs, events.map((e) => ({ id: e.id, dedupeKey: e.dedupe_key, state: e.state, resolvedAt: e.resolved_at })), now);
  const at = now.toISOString();
  const taken = new Set(events.filter((e) => e.state === "open").map((e) => e.code));
  for (const f of r.fresh) {
    const code = newCode(taken);
    taken.add(code);
    await sql`
      insert into notify_events (id, plant_id, category, kind, dedupe_key, label, href, age_min, code, opened_at, last_seen_at)
      values (${crypto.randomUUID()}, ${plantId}, ${categoryOfKind(f.obs.kind)!}, ${f.obs.kind}, ${f.key}, ${f.obs.label.slice(0, 160)}, ${f.obs.href.slice(0, 300)}, ${f.obs.ageMin === null ? null : Math.round(f.obs.ageMin)}, ${code}, ${at}::timestamptz, ${at}::timestamptz)
      on conflict do nothing
    `;
  }
  for (const id of r.seen) await sql`update notify_events set last_seen_at = ${at}::timestamptz where id = ${id}`;
  for (const id of r.reopen) {
    const code = newCode(taken);
    taken.add(code);
    await sql`update notify_events set state = 'open', resolved_at = null, last_seen_at = ${at}::timestamptz, code = ${code} where id = ${id} and state = 'resolved'`;
  }
  for (const id of r.gone) await sql`update notify_events set state = 'resolved', resolved_at = ${at}::timestamptz where id = ${id} and state = 'open'`;
}

// ───────────── the tick ─────────────

type SentRow = { event_id: string; user_id: string; phase: string; at: string; status: string };

const basePhase = (p: string) => p.split(":")[0] as Phase;

/** one plant: events, due messages, limits, daily summary, reads for replies. Returns a short log line */
export async function notifyPlant(sql: Sql, plantId: string, now: Date, late: (plantId: string) => Promise<LateJobs> = lateJobs): Promise<string> {
  const s = await plantSettings(sql, plantId);
  if (!s.enabled) return "off";
  const cats = await categorySettings(sql, plantId);
  await syncEvents(sql, plantId, await observe(sql, plantId, now), now);
  const who = await people(sql, plantId);
  const rcps = (await recipients(sql, plantId)).filter((r) => {
    const p = who.get(r.userId);
    return p && p.phone && !p.optedOut;
  });
  const events = await eventRows(sql, plantId, now);
  await reachIncidents(sql, plantId, events, rcps, now);
  const sent = await sql<SentRow>`
    select s.event_id, s.user_id, s.phase, to_json(s.created_at)#>>'{}' as at, s.status from notify_sends s
    where s.plant_id = ${plantId} and s.event_id is not null and s.event_id in (select id from notify_events where plant_id = ${plantId} and (state = 'open' or resolved_at > ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz))
  `;
  const realSent = sent.filter((x) => x.status !== "held");
  const cands: Candidate[] = [];
  for (const e of events) {
    if (e.category !== "fault" && e.category !== "approval") continue;
    const due = dueMessages(
      { id: e.id, category: e.category, kind: e.kind, state: e.state, openedAt: e.opened_at, answeredAt: e.answered_at },
      rcps.map((r) => ({ memberId: r.userId, category: r.category, level: r.level, kinds: r.kinds })),
      realSent.map((x) => ({ eventId: x.event_id, memberId: x.user_id, phase: basePhase(x.phase), at: x.at })),
      cats[e.category],
      now,
    );
    // only someone who can get a message now: a member of this plant with a valid mobile who did not opt out ("back to normal" too)
    for (const d of due) {
      const p = who.get(d.memberId);
      if (p?.phone && !p.optedOut) cands.push({ eventId: e.id, memberId: d.memberId, phase: d.phase, category: e.category });
    }
  }
  // the day's cap and the hour's count, by WhatsApp job (a digest is one message)
  const dayStart = israelInstant(israelYmd(now), 0).toISOString();
  const counts = await sql<{ user_id: string; category: string; n: number; day: boolean }>`
    select user_id, category, count(distinct wa_job_id)::int as n, false as day from notify_sends
    where plant_id = ${plantId} and status <> 'held' and wa_job_id is not null and created_at > ${new Date(now.getTime() - 3_600_000).toISOString()}::timestamptz group by 1, 2
  `;
  const today = (await sql<{ n: number }>`select count(distinct wa_job_id)::int as n from notify_sends where plant_id = ${plantId} and status <> 'held' and wa_job_id is not null and created_at >= ${dayStart}::timestamptz`)[0]?.n ?? 0;
  let room = Math.max(0, s.dailyCap - today);
  const lastHour: Record<string, number> = {};
  for (const c of counts) lastHour[`${c.user_id}|${c.category}`] = c.n;
  const decisions = applyLimits(cands, lastHour, cats, now);
  const byId = new Map(events.map((e) => [e.id, e]));
  const firstBy = (eventId: string) => {
    const first = realSent.filter((x) => x.event_id === eventId && basePhase(x.phase) === "open").sort((a, b) => a.at.localeCompare(b.at))[0];
    return first ? (who.get(first.user_id)?.name ?? "") : "";
  };
  const phaseKey = (eventId: string, userId: string, phase: Phase) =>
    phase === "reminder" ? `reminder:${sent.filter((x) => x.event_id === eventId && x.user_id === userId && basePhase(x.phase) === "reminder" && x.status !== "held").length + 1}` : phase;
  let queued = 0;
  let held = 0;
  let capHeld = false;
  const digests = new Map<string, { p: Person; category: Category; items: { e: EventRow; phase: string }[] }>();
  for (const d of decisions) {
    const e = byId.get(d.eventId)!;
    const p = who.get(d.memberId)!;
    const phase = phaseKey(d.eventId, d.memberId, d.phase);
    if (d.send === "hold" || room <= 0) {
      held++;
      if (room <= 0) capHeld = true;
      await sql`
        insert into notify_sends (id, plant_id, event_id, user_id, kind, phase, category, lang, chat_tail, status, reason, first_line, created_at)
        values (${crypto.randomUUID()}, ${plantId}, ${e.id}, ${p.userId}, 'event', ${phase}, ${e.category}, ${p.lang}, ${phoneTail(p.phone!)}, 'held', ${room <= 0 ? "daily cap" : "quiet hours or the hour's limit"}, ${e.label.slice(0, 160)}, ${now.toISOString()}::timestamptz)
        on conflict (event_id, user_id, phase) where event_id is not null do nothing
      `;
      continue;
    }
    if (d.send === "digest") {
      const k = `${p.userId}|${e.category}`;
      const g = digests.get(k) ?? { p, category: e.category, items: [] };
      g.items.push({ e, phase });
      digests.set(k, g);
      continue;
    }
    const t = await textsFor(p.lang);
    const body = eventMessage(t, toText(t, e), d.phase, siteOrigin(), firstBy(e.id));
    await clearHeld(sql, plantId, e.id, p.userId, phase);
    await sendTo(sql, plantId, p, body, { kind: "event", eventId: e.id, phase, category: e.category }, s, now);
    queued++;
    room--;
  }
  for (const g of digests.values()) {
    if (room <= 0) {
      // the day's cap is spent: a held row per item (reason 'daily cap'), sent when a new day opens the room
      capHeld = true;
      for (const x of g.items)
        await sql`
          insert into notify_sends (id, plant_id, event_id, user_id, kind, phase, category, lang, chat_tail, status, reason, first_line, created_at)
          values (${crypto.randomUUID()}, ${plantId}, ${x.e.id}, ${g.p.userId}, 'event', ${x.phase}, ${g.category}, ${g.p.lang}, ${phoneTail(g.p.phone!)}, 'held', 'daily cap', ${x.e.label.slice(0, 160)}, ${now.toISOString()}::timestamptz)
          on conflict (event_id, user_id, phase) where event_id is not null do nothing
        `;
      continue;
    }
    const t = await textsFor(g.p.lang);
    const body = digestMessage(t, g.category, g.items.map((x) => toText(t, x.e)), siteOrigin());
    const job = await queueText(sql, plantId, crypto.randomUUID(), g.p.phone!, body, s.dryRun, now);
    for (const x of g.items) {
      await clearHeld(sql, plantId, x.e.id, g.p.userId, x.phase);
      await sql`
        insert into notify_sends (id, plant_id, event_id, user_id, kind, phase, category, lang, chat_tail, wa_job_id, status, first_line, created_at)
        values (${crypto.randomUUID()}, ${plantId}, ${x.e.id}, ${g.p.userId}, 'digest', ${x.phase}, ${g.category}, ${g.p.lang}, ${phoneTail(g.p.phone!)}, ${job}, ${s.dryRun ? "dry_run" : "queued"}, ${x.e.label.slice(0, 160)}, ${now.toISOString()}::timestamptz)
        on conflict (event_id, user_id, phase) where event_id is not null do nothing
      `;
    }
    queued++;
    room--;
  }
  if (capHeld) await dailyCapMail(sql, plantId, s, dayStart, now);
  const daily = room > 0 ? await dailySummary(sql, plantId, s, who, rcps, events, now, late) : 0;
  const reads = await queueReads(sql, plantId, who, now);
  return `events=${events.filter((e) => e.state === "open").length} queued=${queued + daily} held=${held} reads=${reads}`;
}

/**
 * Audit 10.12.2026 #19: what notify could not deliver is an incident of the plant (the platform owner hears it), not a silent row.
 * • an open fault with nobody who can get it (no member with a mobile on the fault category): "notify:no-recipient" (high);
 * • WhatsApp messages of the module (idem ntf:…, the attendance alerts too) that failed or expired in the last 24 hours: "notify:failed".
 * Each is cleared when it is over. Never throws.
 */
export async function reachIncidents(sql: Sql, plantId: string, events: { id: string; category: string; state: string; label: string }[], rcps: { category: string }[], now: Date): Promise<void> {
  try {
    const { reportIncident, clearIncident } = await import("@/lib/incidents/incidents.server");
    const faults = events.filter((e) => e.category === "fault" && e.state === "open");
    if (faults.length && !rcps.some((r) => r.category === "fault")) {
      await reportIncident(
        { plantId, area: "other", kind: "notify-no-recipient", severity: "high", key: "notify:no-recipient", message: `${faults.length} תקלות פתוחות ואין אף מנהל עם נייד שמקבל עליהן וואטסאפ (${faults.slice(0, 3).map((e) => e.label).join(", ")})`.slice(0, 400), fixHint: "ניהול ← התראות: הוסיפו מקבל לקטגוריית תקלות, עם מספר נייד בפרטי העובד", detail: { events: faults.slice(0, 20).map((e) => e.id) } },
        { sql, now },
      );
    } else await clearIncident(sql, plantId, "notify:no-recipient", now, "a fault reaches someone again, or none is open");
    const failed = (await sql<{ n: number; last: string }>`
      select count(*)::int as n, coalesce(max(error), '') as last from meal_wa_jobs
      where plant_id = ${plantId} and split_part(idem, ':', 1) = 'ntf' and status = 'failed' and done_at > ${new Date(now.getTime() - 86_400_000).toISOString()}::timestamptz
    `)[0];
    if (failed && failed.n > 0)
      await reportIncident(
        { plantId, area: "other", kind: "notify-failed", severity: "high", key: "notify:failed", message: `${failed.n} הודעות וואטסאפ של ההתראות לא יצאו ביממה האחרונה (${failed.last.slice(0, 120)})`, fixHint: "בדקו שה־worker של הוואטסאפ מחובר ושהמספרים נכונים", detail: { count: failed.n } },
        { sql, now },
      );
    else await clearIncident(sql, plantId, "notify:failed", now, "no failed message in 24 hours");
  } catch (e) {
    console.error(`[notify] reach incidents of ${plantId} failed: ${e instanceof Error ? e.message.slice(0, 160) : String(e)}`);
  }
}

/**
 * The day's cap stopped a message: ONE mail per plant per Israeli day to the owner (the owner 2.12.2026). The guard is the log itself
 * (`reason = 'daily cap'` since the day began); the mail leaves its own marker row there first, so a failed mail is not retried every
 * 5 minutes. Not in test mode (nothing real is sent then). No mailbox or no owner address: logged, never thrown.
 */
async function dailyCapMail(sql: Sql, plantId: string, s: PlantSettings, dayStart: string, now: Date): Promise<void> {
  if (s.dryRun) return;
  const owner = (await sql<{ user_id: string; email: string }>`
    select m.user_id, u.email from members m join "user" u on u.id = m.user_id where m.plant_id = ${plantId} and (',' || m.roles || ',') like '%,owner,%' and u.email <> '' order by m.created_at limit 1
  `)[0];
  if (!owner) return;
  if ((await sql`select 1 from notify_sends where plant_id = ${plantId} and reason = 'daily cap' and kind = 'event' and phase = 'capmail' and created_at >= ${dayStart}::timestamptz`).length) return;
  await sql`
    insert into notify_sends (id, plant_id, event_id, user_id, kind, phase, status, reason, first_line, created_at)
    values (${crypto.randomUUID()}, ${plantId}, null, ${owner.user_id}, 'event', 'capmail', 'held', 'daily cap', 'mail to the owner', ${now.toISOString()}::timestamptz)
  `;
  try {
    const { sendPlantMail } = await import("@/lib/mes/mail/send.server");
    await sendPlantMail(plantId, {
      to: [owner.email],
      subject: "GOLD FLOW · התראות וואטסאפ: הגעתם לתקרה היומית",
      text: `נשלחו ${s.dailyCap} הודעות וואטסאפ למנהלים היום, והתקרה היומית של המפעל הושגה. הודעות נוספות לא יישלחו עד מחר ומופיעות ביומן השליחות כ"לא נשלח". אפשר להעלות את התקרה בניהול ← התראות וואטסאפ.`,
      fromName: "GOLD FLOW",
    });
  } catch (e) {
    console.error(`[notify] daily cap mail failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** a held row is replaced by the real send (one row per event, person and phase) */
const clearHeld = (sql: Sql, plantId: string, eventId: string, userId: string, phase: string) =>
  sql`delete from notify_sends where plant_id = ${plantId} and event_id = ${eventId} and user_id = ${userId} and phase = ${phase} and status = 'held'`;

function toText(t: Texts, e: EventRow): EventText {
  return { kind: e.kind, label: e.kind === "tileRed" ? t(`opsc.tile.${e.label}`) : e.label, href: e.href, ageMin: e.age_min, code: e.code, category: e.category as Category };
}

/** the daily summary: once per workday per recipient of the category, at the plant's hour */
async function dailySummary(sql: Sql, plantId: string, s: PlantSettings, who: Map<string, Person>, rcps: RecipientRow[], events: EventRow[], now: Date, late: (plantId: string) => Promise<LateJobs>): Promise<number> {
  const dayStart = israelInstant(israelYmd(now), 0).toISOString();
  let n = 0;
  let lateRows: LateJobs | null = null;
  for (const r of rcps.filter((x) => x.category === "digest")) {
    const done = await sql`select 1 from notify_sends where plant_id = ${plantId} and user_id = ${r.userId} and kind = 'daily' and created_at >= ${dayStart}::timestamptz`;
    if (!digestDue(now, s.digestAt, done.length > 0)) continue;
    const p = who.get(r.userId)!;
    const t = await textsFor(p.lang);
    const open = events.filter((e) => e.state === "open");
    // the same count as the ops center's production tile; a board that can't be read leaves the section out, never the summary
    lateRows ??= await late(plantId).catch(() => ({ count: 0, rows: [] }));
    const body = dailyMessage(
      t,
      israelYmd(now),
      { faults: open.filter((e) => e.category === "fault").map((e) => toText(t, e)), approvals: open.filter((e) => e.category === "approval").map((e) => toText(t, e)), late: lateFacts(t, lateRows) },
      siteOrigin(),
    );
    await sendTo(sql, plantId, p, body, { kind: "daily", category: "digest" }, s, now);
    n++;
  }
  return n;
}

/**
 * A read of each recipient's 1:1 chat while something there may be answered: an open, unanswered event sent to them (not just its
 * 'back to normal'), or any message to them in the last hour (for "stop"). One pending read per chat at most (the relay's rule).
 */
async function queueReads(sql: Sql, plantId: string, who: Map<string, Person>, now: Date): Promise<number> {
  const edge = new Date(now.getTime() - READ_AFTER_MINUTES * 60_000).toISOString();
  const users = await sql<{ user_id: string }>`
    select distinct s.user_id from notify_sends s left join notify_events e on e.id = s.event_id
    where s.plant_id = ${plantId} and s.status <> 'held' and s.kind <> 'test'
      and (s.created_at > ${edge}::timestamptz or (e.state = 'open' and e.answered_at is null and s.phase <> 'resolved'))
  `;
  let n = 0;
  for (const u of users) {
    const p = who.get(u.user_id);
    if (!p?.phone) continue;
    const chat = `${p.phone}@c.us`;
    const pending = await sql`select 1 from meal_wa_jobs where plant_id = ${plantId} and chat = ${chat} and kind = 'read' and status in ('pending', 'taken')`;
    if (pending.length) continue;
    await sql`
      insert into meal_wa_jobs (id, plant_id, kind, chat, idem, dry_run, created_at)
      values (${crypto.randomUUID()}, ${plantId}, 'read', ${chat}, ${ntfIdem(`read:${crypto.randomUUID()}`)}, false, ${now.toISOString()}::timestamptz)
    `;
    n++;
  }
  return n;
}

/** Every plant whose module is on and whose owner turned sending on. Off on the server → nothing, without opening the database */
export async function notifyTick(now = new Date()): Promise<Record<string, string>> {
  if (!notifyServerOn()) return {};
  const sql = await getSql();
  const out: Record<string, string> = {};
  await expireNotifyTests(sql, now);
  const plants = await sql<{ plant_id: string }>`select plant_id from notify_settings where enabled`;
  for (const { plant_id } of plants) {
    try {
      if (!(await plantHasModule(plant_id, "notify", sql))) continue;
      out[plant_id] = await notifyPlant(sql, plant_id, now);
    } catch (e) {
      out[plant_id] = `error: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200);
    }
  }
  return out;
}

// ───────────── replies (the relay calls this after a read of a notify chat) ─────────────

type MsgRow = { msg_id: string; from_me: boolean; sender: string; body: string; at: string | null };

/**
 * The messages a read brought from a recipient's chat: only new ones, only from that recipient's own number, only while they are a
 * recipient of this plant. Anything else is marked and logged, never acted on, never answered.
 */
export async function onNotifyRead(sql: Sql, plantId: string, chat: string, now: Date): Promise<number> {
  if (!(await plantHasModule(plantId, "notify", sql))) return 0;
  const s = await plantSettings(sql, plantId);
  const who = await people(sql, plantId);
  const rcps = await recipients(sql, plantId);
  const person = [...who.values()].find((p) => p.phone && `${p.phone}@c.us` === chat) ?? null;
  // the first message we ever sent to this chat: nothing before it is a reply
  const since = person ? (await sql<{ at: string | null }>`select to_json(min(created_at))#>>'{}' as at from notify_sends where plant_id = ${plantId} and user_id = ${person.userId} and status <> 'held'`)[0]?.at : null;
  const msgs = await sql<MsgRow>`
    select msg_id, from_me, sender, body, to_json(at)#>>'{}' as at from meal_wa_messages
    where plant_id = ${plantId} and chat = ${chat} and handled = '' order by at nulls first
  `;
  let acted = 0;
  for (const m of msgs) {
    const mark = (h: string) => sql`update meal_wa_messages set handled = ${h} where plant_id = ${plantId} and chat = ${chat} and msg_id = ${m.msg_id}`;
    if (m.from_me) {
      await mark("ntf:ours");
      continue;
    }
    const log = (action: string, result: string, userId: string | null, eventId: string | null = null) => sql`
      insert into notify_replies (id, plant_id, user_id, chat_tail, msg_id, body, event_id, action, result, created_at)
      values (${crypto.randomUUID()}, ${plantId}, ${userId}, ${phoneTail(chat)}, ${m.msg_id}, ${m.body.slice(0, 500)}, ${eventId}, ${action}, ${result}, ${now.toISOString()}::timestamptz)
      on conflict (plant_id, msg_id) do nothing
    `;
    const isRecipient = person && rcps.some((r) => r.userId === person.userId);
    if (!person || !isRecipient || !senderIsRecipient({ chat, fromMe: m.from_me, sender: m.sender }, person.phone)) {
      await log("ignored", "unknown sender", null);
      await mark("ntf:ignored");
      continue;
    }
    if (!since || !m.at || m.at < since) {
      await mark("ntf:before");
      continue;
    }
    const t = await textsFor(person.lang);
    const reply = parseReply(m.body);
    if (reply.action === "stop") {
      await sql`
        insert into notify_members (plant_id, user_id, opted_out_at) values (${plantId}, ${person.userId}, ${now.toISOString()}::timestamptz)
        on conflict (plant_id, user_id) do update set opted_out_at = excluded.opted_out_at
      `;
      await log("stop", "opted out", person.userId);
      await mark("ntf:stop");
      await sendTo(sql, plantId, person, `🔔 GOLD FLOW\n${t("ntf.reply.stopped")}`, { kind: "reply" }, s, now);
      acted++;
      continue;
    }
    if (person.optedOut) {
      await log("ignored", "opted out", person.userId);
      await mark("ntf:optedout");
      continue;
    }
    // the open, unanswered events this person was sent (not their 'back to normal'), with their codes
    const open = await sql<{ id: string; code: string; label: string; kind: NotifyKind; category: Category }>`
      select distinct e.id, e.code, e.label, e.kind, e.category from notify_events e join notify_sends s on s.event_id = e.id
      where e.plant_id = ${plantId} and e.state = 'open' and e.answered_at is null and s.user_id = ${person.userId} and s.status <> 'held' and s.phase <> 'resolved'
    `;
    if (reply.action === "unknown") {
      await log("unknown", "help sent", person.userId);
      await mark("ntf:unknown");
      await sendTo(sql, plantId, person, `🔔 GOLD FLOW\n${t("ntf.reply.help")}`, { kind: "reply" }, s, now);
      continue;
    }
    const pick = pickEvent(reply, open);
    if ("ask" in pick) {
      await log("ack", "ambiguous", person.userId);
      await mark("ntf:ask");
      const list = pick.ask.slice(0, 8).map((e) => `#${e.code} ${t(`ntf.kind.${e.kind}`)}: ${e.kind === "tileRed" ? t(`opsc.tile.${e.label}`) : e.label}`);
      await sendTo(sql, plantId, person, [`🔔 GOLD FLOW`, t("ntf.reply.which"), ...list].join("\n"), { kind: "reply" }, s, now);
      continue;
    }
    if ("none" in pick) {
      await log("ack", "no open request", person.userId);
      await mark("ntf:none");
      await sendTo(sql, plantId, person, `🔔 GOLD FLOW\n${t("ntf.reply.none")}`, { kind: "reply" }, s, now);
      continue;
    }
    const done = await sql<{ id: string }>`
      update notify_events set answered_at = ${now.toISOString()}::timestamptz, answered_by = ${person.name}, answer = ${`ack${reply.note ? `: ${reply.note}` : ""}`.slice(0, 300)}
      where id = ${pick.event.id} and answered_at is null returning id
    `;
    await log("ack", done.length ? "acknowledged" : "already answered", person.userId, pick.event.id);
    await mark("ntf:ack");
    await sendTo(sql, plantId, person, `🔔 GOLD FLOW\n👍 ${t("ntf.reply.acked", { code: pick.event.code })}`, { kind: "reply" }, s, now);
    acted++;
  }
  return acted;
}

// ───────────── the test button ─────────────

/** one real message (not dry, even in test mode) to one recipient, in their language; one a minute; expires after 10 minutes */
export async function queueNotifyTest(sql: Sql, plantId: string, userId: string, now: Date): Promise<"queued" | "no-phone" | "rate" | "not-member"> {
  const p = (await people(sql, plantId)).get(userId);
  if (!p) return "not-member";
  if (!p.phone) return "no-phone";
  const recent = await sql`select 1 from notify_sends where plant_id = ${plantId} and user_id = ${userId} and kind = 'test' and created_at > ${new Date(now.getTime() - 60_000).toISOString()}::timestamptz`;
  if (recent.length) return "rate";
  const t = await textsFor(p.lang);
  await sendTo(sql, plantId, p, testMessage(t, hmNow(now)), { kind: "test" }, await plantSettings(sql, plantId), now, true);
  return "queued";
}

/** a test message not handed out within 10 minutes is not sent late */
export async function expireNotifyTests(sql: Sql, now: Date): Promise<number> {
  const edge = new Date(now.getTime() - TEST_EXPIRE_MINUTES * 60_000).toISOString();
  const r = await sql<{ id: string }>`
    update meal_wa_jobs j set status = 'failed', done_at = ${now.toISOString()}::timestamptz, error = 'expired: test message older than 10 minutes, not sent'
    from notify_sends s
    where s.wa_job_id = j.id and s.kind = 'test' and j.status in ('pending', 'taken') and j.created_at < ${edge}::timestamptz
    returning j.id
  `;
  return r.length;
}

