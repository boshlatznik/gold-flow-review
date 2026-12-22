/**
 * What the automation does with the groups AFTER the order closed (the owner 9.12.2026; on 8.12 at 11:03 the owner wrote "תוסיף גם לשרית…" in the
 * restaurant group after closing and at 12:37 the restaurant answered "11 היום", while the system had 10: nobody was told).
 * Rule: until the end of the Israel day the automation keeps reading the groups and sorts every new message into one of three kinds:
 *   add    — an addition for a named person, from an owner / admin (the owner 9.12: "אתה תוסיף ואתה תאשר בקבוצה"): written at once as an ordinary late
 *            meal (the addLateMeal path), then confirmed in the group. Never sent to the restaurant.
 *   ask    — the same kind of message, but not safe to write (the name is ambiguous or missing, or the sender is not an owner / admin):
 *            nothing is written; one question goes to the group and the late screen shows it.
 *   count  — the restaurant's own count ("11 היום"), stored per plant and day.
 *   ignore — everything else.
 * Pure functions only: no database, no network, no clock. The server (server/post-close.server.ts) decides nothing by itself.
 */
// No imports on purpose: this file runs under plain `node --test` (npm test) as well as inside the app.

const BOT_MARK = "🤖";
const ilClock = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
/** minutes since midnight, Israel clock (the same value as lib/mes/rules/dates minuteInIsrael) */
function israelMinute(d: Date): number {
  const p = ilClock.formatToParts(d);
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
}

// ───────────── the restaurant's count ─────────────

/** Hebrew digits are written as ASCII digits in WhatsApp; Arabic-Indic / Hebrew-keyboard digits are normalised first */
const asciiDigits = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660));

/**
 * Things that look like a number and are not a count: phone numbers, times, dates, prices.
 * Replaced with a neutral word so a neighbouring "היום" cannot pick them up.
 */
function stripNoise(text: string): string {
  return asciiDigits(text)
    .replace(/(?:\+?972|0)[\s-]?5\d[\s-]?\d{3}[\s-]?\d{4}/g, " # ") // mobile phones, with or without separators
    .replace(/\+?\d[\d\s-]{7,}\d/g, " # ") // any other long digit run (landline, id, order number)
    .replace(/\b\d{1,2}[:.]\d{2}\b/g, " # ") // 12:37, 11.30
    .replace(/\b\d{1,2}[/.]\d{1,2}(?:[/.]\d{2,4})?\b/g, " # ") // 8/12, 08.12.2026
    .replace(/(?:₪|ש"ח|שח|ש״ח|שקל(?:ים)?|nis|ils)\s*\d+(?:[.,]\d+)?|\d+(?:[.,]\d+)?\s*(?:₪|ש"ח|שח|ש״ח|שקל(?:ים)?|nis|ils)/gi, " # ") // prices
    .replace(/\d+[.,]\d+/g, " # "); // decimals
}

const MAX_COUNT = 300;

/**
 * The restaurant's count from one message: "11 היום", "היום 11", "היום יש 11 מנות", "סה״כ 11 מנות להיום".
 * Needs a number next to "היום" (up to two small filler words between). null when there is none, or more than one different candidate.
 */
export function parseRestaurantCount(text: string): number | null {
  const t = stripNoise(text).replace(/[״"׳']/g, "").replace(/\s+/g, " ");
  if (!/היום/.test(t)) return null;
  const filler = "(?:\\s+(?:יש|סהכ|סך הכל|סך|הכל|מנות|ארוחות|בסך הכל))";
  const after = new RegExp(`(?:^|[^\\d])(\\d{1,3})(?:${filler}){0,2}\\s*היום`, "g"); // "11 היום", "11 מנות היום"
  const before = new RegExp(`היום(?:${filler}){0,2}\\s*[-:–=]?\\s*(\\d{1,3})(?!\\d)`, "g"); // "היום 11", "היום יש 11"
  const found = new Set<number>();
  for (const re of [after, before]) for (const m of t.matchAll(re)) found.add(Number(m[1]));
  // any other standalone number in the message (after the noise is removed) means this is not a plain count
  const others = new Set([...t.matchAll(/(?:^|[^\d])(\d{1,4})(?!\d)/g)].map((m) => Number(m[1])));
  if (others.size > 1) return null;
  const ok = [...found].filter((n) => n >= 1 && n <= MAX_COUNT);
  return ok.length === 1 && found.size === 1 ? ok[0]! : null;
}

// ───────────── an addition for a named person ─────────────

export type Person = { userId: string; name: string };
/** ambiguous: two or more people share the first name that was written; never guessed, the sender is asked instead */
export type Addition = { userId: string; name: string; note: string; matched: boolean; ambiguous: boolean };

const ADD_VERB = /(?:^|[\s,.:;!-])(?:תוסי[פף]|תוסיפו|תוסיפי|הוסי[פף]|הוסיפו|הוס[פף]|להוסי[פף]|תרשו[םמ]|תרשמו|רשו[םמ]|רשמו|תזמי[ןנ]|תזמינו|הזמינו|תכניס|הכניסו|תכניסו)(?=$|[\s,.:;!?-])/;
const BOT_WORD = /(?:^|[\s,.:;!(-])בוט(?=$|[\s,.:;!?)-])/;
const SKIP_WORDS = new Set(["גם", "עוד", "בבקשה", "נא", "את", "אותו", "אותה", "לי", "ה", "בוט", "אחת", "אחד"]);

const HEB = /[֐-׿]/;
const clean = (s: string) => s.replace(/[֑-ׇ]/g, "").replace(/[״"׳'`]/g, "").trim();

/** the text right after the verb, up to the first sentence break: the name, then what to eat */
function afterVerb(text: string): string {
  const m = ADD_VERB.exec(text);
  return m ? text.slice(m.index + m[0].length) : "";
}

/**
 * Which person the message adds. The name follows the verb with the Hebrew "ל" prefix ("תוסיף גם לשרית") or "את" ("תרשום את שרית").
 * A name is matched to the plant's people by first name or full name; two people with the same first name are never guessed (a free name is
 * suggested instead, and the manager picks). A name that is not in the list at all is kept as a free name. null = no addition in the text.
 */
export function parseAddition(text: string, people: Person[]): Addition | null {
  if (!ADD_VERB.test(text)) return null;
  const rest = afterVerb(text).trim();
  const words = rest.split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < words.length && SKIP_WORDS.has(clean(words[i]!).replace(/[,.:;!?]+$/, ""))) i++;
  const first = words[i];
  if (!first) return null;
  const tok1 = clean(first).replace(/[,.:;!?]+$/, "");
  if (tok1.length < 2 || !HEB.test(tok1)) return null;
  const tok2raw = words[i + 1] ? clean(words[i + 1]!) : "";
  const tok2 = /[,.:;!?]$/.test(first) ? "" : tok2raw.replace(/[,.:;!?]+$/, "");
  const full = (n: string) => clean(n).replace(/\s+/g, " ");
  const nameKey = (n: string) => full(n).toLowerCase();
  const firstOf = (n: string) => nameKey(n).split(" ")[0] ?? "";
  // candidates: as written, then without the "ל" prefix. Two words first (full name), then one (first name)
  const unprefixed = (w: string) => (w.startsWith("ל") && w.length > 2 ? w.slice(1) : w);
  const attempts: { name: string; used: number }[] = [];
  if (tok2 && HEB.test(tok2)) {
    attempts.push({ name: `${tok1} ${tok2}`, used: 2 }, { name: `${unprefixed(tok1)} ${tok2}`, used: 2 });
  }
  attempts.push({ name: tok1, used: 1 }, { name: unprefixed(tok1), used: 1 });
  for (const a of attempts) {
    const key = nameKey(a.name);
    const byFull = people.filter((p) => nameKey(p.name) === key);
    if (byFull.length === 1) return finish(byFull[0]!, a.used, true);
    if (a.used === 1) {
      const byFirst = people.filter((p) => firstOf(p.name) === key);
      if (byFirst.length === 1) return finish(byFirst[0]!, 1, true);
      if (byFirst.length > 1) return finish({ userId: "", name: a.name }, 1, false, true);
    }
  }
  // not in the list: a free name, only when the word carries the "ל" prefix or follows "את" (otherwise it is probably a dish)
  const prefixed = tok1.startsWith("ל") && tok1.length > 2;
  const afterEt = words.slice(0, i).some((w) => clean(w) === "את");
  if (!prefixed && !afterEt) return null;
  return finish({ userId: "", name: prefixed ? unprefixed(tok1) : tok1 }, 1, false);

  function finish(p: Person, used: number, matched: boolean, ambiguous = false): Addition {
    const tail = words.slice(i + used).join(" ");
    return { userId: p.userId, name: p.name, note: noteOf(tail), matched, ambiguous };
  }
}

/** what to eat: the rest of the message, without the "who could not order" clause, short and on one line */
function noteOf(tail: string): string {
  return tail
    .replace(/^[\s,.:;!-]+/, "")
    .replace(/^ש(?:לא)?\s*\S+(?:\s+\S+)?\s+(?:להזמין|הזמינה|הזמין)[\s,.:;!-]*/, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

// ───────────── sorting one message ─────────────

export type PostCloseMessage = { chat: string; fromMe: boolean; kind: string; body: string; at: string };
export type PostCloseContext = {
  restaurantChat: string;
  /** the sender is an owner / admin of the plant (matched by phone) */
  senderTrusted: boolean;
  people: Person[];
  cutoff: number;
};
export type PostClose =
  | { kind: "count"; count: number }
  | { kind: "add"; addition: Addition }
  | { kind: "ask"; why: "no-name" | "ambiguous" | "not-admin" | "unknown-name"; addition: Addition | null }
  | { kind: "ignore"; why: string };

/** was the message written after the closing time of its own Israel day */
export const writtenAfterClose = (at: string, cutoff: number): boolean => {
  const t = Date.parse(at);
  return !Number.isNaN(t) && israelMinute(new Date(t)) >= cutoff;
};

export function classifyPostClose(m: PostCloseMessage, c: PostCloseContext): PostClose {
  if (m.fromMe || m.kind !== "text") return { kind: "ignore", why: "not a text from a person" };
  const body = m.body.trim();
  if (!body) return { kind: "ignore", why: "empty" };
  if (body.startsWith(BOT_MARK)) return { kind: "ignore", why: "the bot's own message" };
  if (!writtenAfterClose(m.at, c.cutoff)) return { kind: "ignore", why: "before closing" };
  // the restaurant's count: only from the restaurant's group
  if (m.chat === c.restaurantChat) {
    const count = parseRestaurantCount(body);
    if (count !== null && !ADD_VERB.test(body)) return { kind: "count", count };
  }
  // an addition: an owner / admin writes it at once; anyone else only gets a question, and only when they call the bot
  if (ADD_VERB.test(body) && (c.senderTrusted || BOT_WORD.test(body))) {
    const addition = parseAddition(body, c.people);
    if (!c.senderTrusted) return { kind: "ask", why: "not-admin", addition };
    if (!addition) return { kind: "ask", why: "no-name", addition: null };
    if (addition.ambiguous) return { kind: "ask", why: "ambiguous", addition };
    // a name that is no one in the plant ("תוסיף למחר …", "תוסיף לכולם …") is asked, never written (release-1209 review of #480)
    if (!addition.matched) return { kind: "ask", why: "unknown-name", addition };
    return { kind: "add", addition };
  }
  return { kind: "ignore", why: "not a count and not an addition" };
}

// ───────────── the mismatch ─────────────

export type MismatchInput = {
  /** the restaurant's count for the day; null = it has not said */
  restaurant: number | null;
  /** normal orders plus late meals (one row per meal) */
  system: number;
};
export type Mismatch = { state: "unknown" | "match" | "mismatch"; restaurant: number | null; system: number };

/** the decision: unknown (no count yet), match, or mismatch */
export function mismatchOf(i: MismatchInput): Mismatch {
  const state = i.restaurant === null ? "unknown" : i.restaurant === i.system ? "match" : "mismatch";
  return { state, restaurant: i.restaurant, system: i.system };
}

/**
 * The daily check (the owner 9.12: "נוהל בדיקה קבוע"): the claim keys. The result is posted once per outcome per day (a "match" and a "mismatch" can
 * both appear on a day when the totals change later), the mail only for the mismatch, and a re-read repeats nothing.
 */
export const checkAction = (state: "match" | "mismatch" | "mail" | "nocount") => (state === "match" ? "check:match" : state === "mismatch" ? "check:mismatch" : state === "mail" ? "check:mail" : "check:nocount");

/** a message is turned into at most one suggestion: the same chat + message id is always the same key */
export const suggestionKey = (chat: string, msgId: string) => `${chat}\u0000${msgId}`;
