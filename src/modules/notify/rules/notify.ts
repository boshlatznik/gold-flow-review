/**
 * WhatsApp notifications to the plant's managers (the owner 2.12.2026: "WhatsApp is not only for the restaurant. It is also for running
 * updates on faults, and for approval requests of all kinds. A manager's number must be chosen to receive the requests on WhatsApp";
 * spec docs/specs/whatsapp-notify.md, approved by the CTO 2.12).
 *
 * Pure rules, no I/O (browser and tests): which open items are notifications, their dedupe keys, quiet hours, the rate limit and the
 * digest, escalation and reminders, reply parsing, request codes and the message text. The server (server/notify.server.ts) reads the
 * database, calls these, and writes WhatsApp jobs.
 */
import { minuteInIsrael, israelYmd } from "@/lib/mes/rules/dates";
import { isBusinessDay } from "@/lib/mes/rules/business-days";

export const CATEGORIES = ["fault", "approval", "digest"] as const;
export type Category = (typeof CATEGORIES)[number];
export const isCategory = (v: unknown): v is Category => typeof v === "string" && (CATEGORIES as readonly string[]).includes(v);

/**
 * The ops center's open-item kinds (`opsItems`, modules/ops_center) that are a notification, by category. The same list the /ops page
 * shows, so a WhatsApp fault and the screen never disagree. `tileRed` is a red /ops tile (`buildTiles`).
 */
export const FAULT_KINDS = ["agentOffline", "hashAgentOffline", "printStuck", "noteFailed", "poFailed", "poSendFailed", "backupOld", "tileRed"] as const;
export const APPROVAL_KINDS = ["draft", "poDraft", "noteDraft", "jobRelease", "noteDiff"] as const;
export type FaultKind = (typeof FAULT_KINDS)[number];
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export type NotifyKind = FaultKind | ApprovalKind;

export function categoryOfKind(kind: string): Category | null {
  if ((FAULT_KINDS as readonly string[]).includes(kind)) return "fault";
  if ((APPROVAL_KINDS as readonly string[]).includes(kind)) return "approval";
  return null;
}

/** The kinds a cell can be narrowed to; none for the digest, which is not tied to a kind */
export function kindsOfCategory(category: Category): readonly string[] {
  return category === "fault" ? FAULT_KINDS : category === "approval" ? APPROVAL_KINDS : [];
}

/** A cell's kinds as saved: only kinds of its category, once each, in the list's order. Every kind chosen = none chosen (all of them) */
export function cleanKinds(category: Category, kinds: readonly string[]): string[] {
  const all = kindsOfCategory(category);
  const picked = all.filter((k) => kinds.includes(k));
  return picked.length === all.length ? [] : picked;
}

/** The "סוגים" checkbox: [] means all kinds, so unticking one from "all" leaves the others */
export function toggleKind(category: Category, kinds: readonly string[], kind: string): string[] {
  const all = kindsOfCategory(category);
  const current = kinds.length ? kinds : all;
  const next = current.includes(kind) ? current.filter((k) => k !== kind) : [...current, kind];
  return cleanKinds(category, next.length ? next : current);
}

/** The levels of a recipient in a category: gets it at once, or only when nobody answered (first and second escalation) */
export const LEVELS = ["primary", "escalation", "escalation2"] as const;
export type Level = (typeof LEVELS)[number];
export const isLevel = (v: unknown): v is Level => typeof v === "string" && (LEVELS as readonly string[]).includes(v);

export type CategorySettings = {
  category: Category;
  /** "HH:MM" Israel time; from > to = across midnight; equal = no quiet hours */
  quietFrom: string;
  quietTo: string;
  /** Friday, Saturday and holidays (the plant's rest days) quiet all day */
  quietWeekend: boolean;
  /** messages per recipient per 60 minutes in this category; the rest go out as one digest */
  perHour: number;
  /** no answer this long (minutes outside quiet hours) → the next level */
  escalateAfterMin: number;
  /** a fault still open this long after its last message → a reminder (0 = never) */
  remindAfterMin: number;
};

export const DEFAULT_CATEGORIES: Record<Category, CategorySettings> = {
  fault: { category: "fault", quietFrom: "20:00", quietTo: "06:30", quietWeekend: true, perHour: 4, escalateAfterMin: 60, remindAfterMin: 240 },
  approval: { category: "approval", quietFrom: "18:00", quietTo: "07:30", quietWeekend: true, perHour: 4, escalateAfterMin: 60, remindAfterMin: 0 },
  digest: { category: "digest", quietFrom: "00:00", quietTo: "00:00", quietWeekend: true, perHour: 1, escalateAfterMin: 0, remindAfterMin: 0 },
};

/** Per plant, per day: over this many messages, nothing more is sent that day and the owner gets one mail */
export const DAILY_CAP_DEFAULT = 150;
/** A daily summary at this hour on workdays */
export const DIGEST_AT_DEFAULT = "07:30";
/** An event that closes and opens again within this many minutes is the same event (flapping) */
export const FLAP_MINUTES = 15;
/** A test message per recipient per minute; expired after 10 minutes, like the meals worker test (#285) */
export const TEST_RATE_SECONDS = 60;
export const TEST_EXPIRE_MINUTES = 10;
/** Replies are read from a recipient's chat while a request is open there, and this long after it */
export const READ_AFTER_MINUTES = 60;

const HM = /^([01]\d|2[0-3]):([0-5]\d)$/;
export const isHm = (v: unknown): v is string => typeof v === "string" && HM.test(v);
export const hmMinutes = (hm: string): number => {
  const m = HM.exec(hm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : 0;
};

/** The plant's rest day (Friday, Saturday, a holiday), by the Israeli calendar date */
export function isRestDay(ymd: string): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  return !isBusinessDay(new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1));
}

/** Inside the category's quiet time at this moment (Israel time) */
export function inQuiet(now: Date, s: Pick<CategorySettings, "quietFrom" | "quietTo" | "quietWeekend">): boolean {
  if (s.quietWeekend && isRestDay(israelYmd(now))) return true;
  const from = hmMinutes(s.quietFrom);
  const to = hmMinutes(s.quietTo);
  if (from === to) return false;
  const m = minuteInIsrael(now);
  return from < to ? m >= from && m < to : m >= from || m < to;
}

/** Minutes between two moments that were not quiet for the category (5-minute steps, at most 7 days) */
export function awakeMinutes(from: Date, to: Date, s: Pick<CategorySettings, "quietFrom" | "quietTo" | "quietWeekend">): number {
  const STEP = 5;
  let total = 0;
  const end = Math.min(to.getTime(), from.getTime() + 7 * 86_400_000);
  for (let t = from.getTime(); t < end; t += STEP * 60_000) if (!inQuiet(new Date(t), s)) total += Math.min(STEP, (end - t) / 60_000);
  return Math.round(total);
}

// ───────────── events and dedupe ─────────────

/** What the sources report open right now (an ops-center item or a red tile) */
export type Observation = { kind: NotifyKind; label: string; href: string; ageMin: number | null };

/** One event per open problem: the same kind and the same thing (computer, PO number, note) is the same event */
export function dedupeKey(o: Pick<Observation, "kind" | "label">): string {
  const cat = categoryOfKind(o.kind) ?? "fault";
  return `${cat}:${o.kind}:${o.label.trim().replace(/\s+/g, " ").toLowerCase().slice(0, 120)}`;
}

export type OpenEvent = { id: string; dedupeKey: string; state: "open" | "resolved"; resolvedAt: string | null };

/**
 * The sources' observations against the events in the database. New = open an event; seen = still open (touch last_seen); gone = an
 * open event nobody reports any more (resolve it); reopen = a resolved event seen again within FLAP_MINUTES (the same event).
 */
export function reconcile(obs: Observation[], events: OpenEvent[], now: Date) {
  const byKey = new Map<string, Observation>();
  for (const o of obs) if (categoryOfKind(o.kind)) byKey.set(dedupeKey(o), o);
  const open = new Map(events.filter((e) => e.state === "open").map((e) => [e.dedupeKey, e]));
  const recent = new Map(
    events
      .filter((e) => e.state === "resolved" && e.resolvedAt && now.getTime() - Date.parse(e.resolvedAt) < FLAP_MINUTES * 60_000)
      .map((e) => [e.dedupeKey, e]),
  );
  const fresh: { key: string; obs: Observation }[] = [];
  const seen: string[] = [];
  const reopen: string[] = [];
  for (const [key, o] of byKey) {
    const e = open.get(key);
    if (e) seen.push(e.id);
    else if (recent.get(key)) reopen.push(recent.get(key)!.id);
    else fresh.push({ key, obs: o });
  }
  const gone = [...open.values()].filter((e) => !byKey.has(e.dedupeKey)).map((e) => e.id);
  return { fresh, seen, reopen, gone };
}

// ───────────── who gets what, and when ─────────────

export type Phase = "open" | "reminder" | "escalate1" | "escalate2" | "resolved";

export type EventForPlan = {
  id: string;
  category: Category;
  kind: NotifyKind;
  state: "open" | "resolved";
  openedAt: string;
  answeredAt: string | null;
};
/** what was already sent for the event (or held), by member and phase */
export type SentForPlan = { eventId: string; memberId: string; phase: Phase; at: string };
export type RecipientForPlan = { memberId: string; category: Category; level: Level; kinds: string[] };

const levelOf: Record<Exclude<Phase, "reminder" | "resolved">, Level> = { open: "primary", escalate1: "escalation", escalate2: "escalation2" };

const wants = (r: RecipientForPlan, e: Pick<EventForPlan, "category" | "kind">) => r.category === e.category && (r.kinds.length === 0 || r.kinds.includes(e.kind));

/**
 * The messages an event is due now, ignoring quiet hours and the rate limit (applyLimits does those):
 * - open: every primary recipient of its category / kind that hasn't got it;
 * - escalate1 / escalate2: nobody answered, and the previous level's first message is older than escalateAfterMin (awake minutes);
 * - reminder: a fault still open, not answered, its newest message to that member older than remindAfterMin (awake minutes); at most 3;
 * - resolved: a fault that closed → every member that got its opening (approvals close silently: done on the screen).
 */
export function dueMessages(e: EventForPlan, recipients: RecipientForPlan[], sent: SentForPlan[], s: CategorySettings, now: Date): { memberId: string; phase: Phase }[] {
  const mine = sent.filter((x) => x.eventId === e.id);
  const has = (memberId: string, phase: Phase) => mine.some((x) => x.memberId === memberId && x.phase === phase);
  const out: { memberId: string; phase: Phase }[] = [];
  if (e.state === "resolved") {
    if (e.category !== "fault") return [];
    const got = new Set(mine.filter((x) => x.phase !== "resolved").map((x) => x.memberId));
    for (const m of got) if (!has(m, "resolved")) out.push({ memberId: m, phase: "resolved" });
    return out;
  }
  const rs = recipients.filter((r) => wants(r, e));
  for (const r of rs.filter((x) => x.level === "primary")) if (!has(r.memberId, "open")) out.push({ memberId: r.memberId, phase: "open" });
  if (!e.answeredAt && s.escalateAfterMin > 0) {
    const steps: [Phase, Phase][] = [["open", "escalate1"], ["escalate1", "escalate2"]];
    for (const [prev, next] of steps) {
      const firstPrev = mine.filter((x) => x.phase === prev).map((x) => Date.parse(x.at)).sort((a, b) => a - b)[0];
      if (firstPrev === undefined) break;
      if (awakeMinutes(new Date(firstPrev), now, s) < s.escalateAfterMin) break;
      const level = levelOf[next as "escalate1" | "escalate2"];
      for (const r of rs.filter((x) => x.level === level)) if (!has(r.memberId, next) && !has(r.memberId, "open")) out.push({ memberId: r.memberId, phase: next });
    }
  }
  if (e.category === "fault" && !e.answeredAt && s.remindAfterMin > 0) {
    const byMember = new Map<string, SentForPlan[]>();
    for (const x of mine) byMember.set(x.memberId, [...(byMember.get(x.memberId) ?? []), x]);
    for (const [memberId, list] of byMember) {
      if (list.filter((x) => x.phase === "reminder").length >= 3) continue;
      const last = Math.max(...list.map((x) => Date.parse(x.at)));
      if (awakeMinutes(new Date(last), now, s) >= s.remindAfterMin && !out.some((o) => o.memberId === memberId)) out.push({ memberId, phase: "reminder" });
    }
  }
  return out;
}

export type Candidate = { eventId: string; memberId: string; phase: Phase; category: Category };
export type Decision = Candidate & { send: "single" | "digest" | "hold" };

/**
 * Quiet hours and the rate limit, per recipient and category. Quiet → hold (kept, sent when the quiet time ends). Otherwise up to
 * perHour single messages in a rolling hour (counting what was sent); when more are due than the room left, the room left minus one go
 * out single and the rest share one digest message — so a burst is never more than perHour messages in the hour.
 */
export function applyLimits(cands: Candidate[], sentLastHour: Record<string, number>, settings: Record<Category, CategorySettings>, now: Date): Decision[] {
  const out: Decision[] = [];
  const groups = new Map<string, Candidate[]>();
  for (const c of cands) {
    const k = `${c.memberId}|${c.category}`;
    groups.set(k, [...(groups.get(k) ?? []), c]);
  }
  for (const [k, list] of groups) {
    const s = settings[list[0]!.category];
    if (inQuiet(now, s)) {
      out.push(...list.map((c) => ({ ...c, send: "hold" as const })));
      continue;
    }
    const room = Math.max(0, s.perHour - (sentLastHour[k] ?? 0));
    if (list.length <= room) out.push(...list.map((c) => ({ ...c, send: "single" as const })));
    else if (room === 0) out.push(...list.map((c) => ({ ...c, send: "hold" as const })));
    else {
      const singles = room - 1;
      list.forEach((c, i) => out.push({ ...c, send: i < singles ? "single" : "digest" }));
    }
  }
  return out;
}

/** The daily summary is due: a workday, at or after its hour, not yet sent today */
export function digestDue(now: Date, at: string, sentToday: boolean): boolean {
  if (sentToday || isRestDay(israelYmd(now))) return false;
  return minuteInIsrael(now) >= hmMinutes(at) && minuteInIsrael(now) < hmMinutes(at) + 180;
}

// ───────────── request codes and replies ─────────────

/** no 0/O, 1/I/L: a code someone reads on a phone and types back */
const CODE_ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/**
 * A 3-character code not in use among the plant's open events. Never digits only: parseReply takes a bare "234" for the reply's
 * words, not for a code (so "1 234" would not pick its event when several are open).
 */
export function newCode(taken: ReadonlySet<string>, rand: () => number = Math.random): string {
  for (let i = 0; i < 500; i++) {
    let c = "";
    for (let j = 0; j < 3; j++) c += CODE_ABC[Math.floor(rand() * CODE_ABC.length) % CODE_ABC.length];
    if (/^\d+$/.test(c)) continue;
    if (!taken.has(c)) return c;
  }
  throw new Error("no free request code");
}

export type Reply = { action: "ack" | "stop" | "unknown"; code: string | null; note: string };

const WORDS: Record<"ack" | "stop", string[]> = {
  ack: ["1", "ראיתי", "מטפל", "מטפלת", "ok", "seen", "เห็นแล้ว", "รับทราบ", "देखा", "ठीक"],
  stop: ["הפסק", "הפסיקי", "stop", "หยุด", "बंद", "रोकें"],
};

/**
 * A recipient's answer: "1", "1 A7K", "#A7K 1", "ראיתי", "stop"… The code is any 3 characters of the code alphabet after '#', or
 * standing alone. Approve / reject are not reply actions in stage A (see the spec §3.2): those requests carry the screen's link.
 */
export function parseReply(text: string): Reply {
  const tokens = String(text ?? "").trim().split(/\s+/).filter(Boolean);
  let code: string | null = null;
  const words: string[] = [];
  for (const tok of tokens) {
    const hash = /^#([A-Za-z2-9]{3})$/.exec(tok);
    // a bare code only in capitals (a typed "yes" is not a code)
    const bare = /^[A-HJ-NP-Z2-9]{3}$/.test(tok) && !/^\d+$/.test(tok);
    if (!code && (hash || bare)) code = (hash ? hash[1]! : tok).toUpperCase();
    else words.push(tok);
  }
  const first = (words[0] ?? "").toLowerCase();
  if (WORDS.stop.includes(first)) return { action: "stop", code, note: "" };
  if (WORDS.ack.includes(first)) return { action: "ack", code, note: words.slice(1).join(" ").slice(0, 300) };
  return { action: "unknown", code, note: "" };
}

/** Which open event a reply is for: its code, or the only open one in that chat. Several and no code = ask */
export function pickEvent<T extends { id: string; code: string }>(reply: Reply, openInChat: T[]): { event: T } | { ask: T[] } | { none: true } {
  if (reply.code) {
    const e = openInChat.find((x) => x.code === reply.code);
    return e ? { event: e } : { none: true };
  }
  if (openInChat.length === 1) return { event: openInChat[0]! };
  if (openInChat.length === 0) return { none: true };
  return { ask: openInChat };
}

/**
 * The reply's sender is the recipient: the chat is the recipient's own phone, the message is not ours, and the sender (when the worker
 * reports one) is the same number. Anything else is never acted on and never answered.
 */
export function senderIsRecipient(msg: { chat: string; fromMe: boolean; sender: string }, phone972: string | null): boolean {
  if (!phone972 || msg.fromMe) return false;
  if (msg.chat !== `${phone972}@c.us`) return false;
  const digits = msg.sender.replace(/\D/g, "");
  return digits === "" || digits === phone972;
}

/** the last 4 digits, for the log and the screen (the full number stays on the member and in the WhatsApp job only) */
export const phoneTail = (v: string): string => {
  const d = v.replace(/\D/g, "");
  return d.length >= 4 ? d.slice(-4) : "";
};

// ───────────── message text ─────────────

/** the screen's address in a message: the site's own, no token (opening it needs the normal sign-in) */
export function deepLink(origin: string, href: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}${href.startsWith("/") ? href : `/${href}`}`;
}

export type Texts = (key: string, vars?: Record<string, string | number>) => string;

export type EventText = { kind: NotifyKind; label: string; href: string; ageMin: number | null; code: string; category: Category };

/** One message for an event in a phase, in the recipient's language (t is that language's book) */
export function eventMessage(t: Texts, e: EventText, phase: Phase, origin: string, firstBy?: string): string {
  const head = `🔔 GOLD FLOW · ${t(`ntf.cat.${e.category}`)}`;
  const what = `${t(`ntf.kind.${e.kind}`)}: ${e.label}`;
  const link = deepLink(origin, e.href);
  if (phase === "resolved") return [head, `✅ ${t("ntf.msg.resolved")}: ${e.label}`, t(`ntf.kind.${e.kind}`)].join("\n");
  const lines = [head];
  if (phase === "reminder") lines.push(`⏰ ${t("ntf.msg.reminder")}`);
  if (phase === "escalate1" || phase === "escalate2") lines.push(`⬆️ ${t("ntf.msg.escalated", { who: firstBy || "—" })}`);
  lines.push(e.category === "fault" ? `⚠️ ${what}` : `📝 ${what}`);
  if (e.ageMin !== null && e.ageMin > 0) lines.push(t("ntf.msg.age", { age: ageText(t, e.ageMin) }));
  lines.push(link, "", `${t("ntf.msg.options")} · #${e.code}`);
  return lines.join("\n");
}

/** Several events for one recipient in one message (the rate limit, or the end of quiet hours) */
export function digestMessage(t: Texts, category: Category, events: EventText[], origin: string): string {
  const lines = [`🔔 GOLD FLOW · ${t(`ntf.cat.${category}`)}`, t("ntf.msg.more", { n: events.length })];
  for (const e of events.slice(0, 15)) lines.push(`• ${t(`ntf.kind.${e.kind}`)}: ${e.label} · #${e.code}`);
  if (events.length > 15) lines.push(`… +${events.length - 15}`);
  lines.push(deepLink(origin, "/ops"));
  return lines.join("\n");
}

export type DailyFacts = { faults: EventText[]; approvals: EventText[]; late: { count: number; worst: string[] } };

/** The ops center's late jobs as the summary's section: the count, and the worst three as "woNo · customer · N days" */
export function lateFacts(t: Texts, late: { count: number; rows: { woNo: string; customer: string; daysLate: number }[] }): DailyFacts["late"] {
  const worst = [...late.rows]
    .sort((a, b) => b.daysLate - a.daysLate)
    .slice(0, 3)
    .map((r) => [r.woNo, r.customer, t("ntf.age.days", { n: Math.max(1, r.daysLate) })].filter(Boolean).join(" · "));
  return { count: Math.max(0, late.count), worst };
}

/** The daily summary (workdays at the plant's hour) */
export function dailyMessage(t: Texts, ymd: string, f: DailyFacts, origin: string): string {
  const [y, m, d] = ymd.split("-");
  const lines = [`🔔 GOLD FLOW · ${t("ntf.cat.digest")} · ${d}.${m}.${y}`];
  if (f.approvals.length) {
    lines.push("", `*${t("ntf.daily.approvals", { n: f.approvals.length })}*`);
    for (const e of f.approvals.slice(0, 6)) lines.push(`• ${t(`ntf.kind.${e.kind}`)}: ${e.label}`);
  }
  if (f.faults.length) {
    lines.push("", `*${t("ntf.daily.faults", { n: f.faults.length })}*`);
    for (const e of f.faults.slice(0, 6)) lines.push(`• ${t(`ntf.kind.${e.kind}`)}: ${e.label}`);
  }
  if (f.late.count) lines.push("", `*${t("ntf.daily.late", { n: f.late.count })}*`, ...f.late.worst.slice(0, 3).map((w) => `• ${w}`));
  if (!f.approvals.length && !f.faults.length && !f.late.count) lines.push("", `✅ ${t("ntf.daily.clear")}`);
  lines.push("", deepLink(origin, "/ops"));
  return lines.join("\n");
}

function ageText(t: Texts, min: number): string {
  if (min < 60) return t("ntf.age.min", { n: Math.round(min) });
  if (min < 48 * 60) return t("ntf.age.hours", { n: Math.round(min / 60) });
  return t("ntf.age.days", { n: Math.round(min / 1440) });
}

/** The fixed test message (as #285), in the recipient's language */
export const testMessage = (t: Texts, hm: string) => `🔔 GOLD FLOW · ${t("ntf.msg.test", { time: hm })}`;

/** idem of a notification job in meal_wa_jobs: the relay's claim-once key. ntf:<send id> */
export const NTF_PREFIX = "ntf";
export const ntfIdem = (sendId: string) => `${NTF_PREFIX}:${sendId}`;
export const isNtfIdem = (idem: string) => idem.startsWith(`${NTF_PREFIX}:`);
