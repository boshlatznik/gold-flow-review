/**
 * פניות תמיכה של מפעל לקוח (הבעלים 9.12.2026: "אם משהו לא תקין, אני רוצה אפשרות חיבור לסוכן AI, אני רוצה מייל אוטומטי אלי"). כללים
 * טהורים בלי מסד: איזו תקלה כמה חמורה, ניקוי הטקסט לפני שהוא יוצא (ל־AI ולמייל), זיהוי כפילות (אותה תקלה באותו מפעל באותה שעה),
 * מתי יוצא מייל (חמור — מיד; רגיל — אחת לרבע שעה למפעל; עד 20 מיילים בשעה, ואחריהם תקציר אחד), העזרה לכל מסך, והקישורים
 * שהעוזר רשאי להציע. השרת: support.server.ts, support-ai.server.ts, support-mail.server.ts; המסכים: components/support-help.tsx.
 */

/** סוגי האירועים שנהיים פנייה. high — הלקוח תקוע עכשיו (מייל מיד); normal — נאסף לרבע שעה */
export const SUPPORT_KINDS = {
  server_error: "normal",
  client_error: "normal",
  wizard_step: "high",
  import_failed: "normal",
  import_errors: "normal",
  pairing_failed: "high",
  test_print_failed: "normal",
  server_no_hello: "high",
  job_no_next: "normal",
  pallet_print_failed: "high",
  help_request: "normal",
} as const satisfies Record<string, Severity>;
export type Severity = "high" | "normal";
export type SupportKind = keyof typeof SUPPORT_KINDS;
export const isSupportKind = (v: unknown): v is SupportKind => typeof v === "string" && Object.hasOwn(SUPPORT_KINDS, v);
export const severityOf = (kind: SupportKind): Severity => SUPPORT_KINDS[kind];
export type IssueStatus = "open" | "answered" | "resolved";
export const ISSUE_STATUSES: IssueStatus[] = ["open", "answered", "resolved"];

/** כמה דקות שרת שחובר יכול לשתוק לפני שזו תקלה */
export const STUCK_HELLO_MINUTES = 10;
/** קליטה שיותר מזה מהשורות שלה נכשלו — תקלה */
export const IMPORT_ERROR_SHARE = 0.2;
/** פקע משוחררת בלי תחנה פעילה / ממתינה — אחרי כמה דקות זו תקלה */
export const NO_NEXT_MINUTES = 30;
/** מיילים לבעל הפלטפורמה בשעה (חלון מתגלגל); אחריהם — תקציר אחד */
export const MAIL_PER_HOUR = 20;
/** פניות רגילות של מפעל נאספות למייל אחד אחרי כמה דקות */
export const BATCH_MINUTES = 15;
/** קריאות לעוזר למפעל (או למשתמש באשף) ביום — אחריהן העזרה הכתובה ו"פתיחת פנייה" */
export const AI_PER_DAY = 60;
/** אורך שאלה / תשובה / הודעה */
export const MAX_TEXT = 1200;

export const SUPPORT_LANGS = ["he", "en", "th", "hi"] as const;
export type SupportLang = (typeof SUPPORT_LANGS)[number];
export const supportLangOf = (v: unknown): SupportLang => ((SUPPORT_LANGS as readonly string[]).includes(String(v)) ? (v as SupportLang) : "he");
export const LANG_NAME: Record<SupportLang, string> = { he: "Hebrew", en: "English", th: "Thai", hi: "Hindi" };

/** מפעל שהעזרה והפניות פועלות בו: edition שאינו 'internal' (חסר / ריק = internal — אות הזהב, מפעלי ניסיון ובדיקות) */
export function supportEdition(edition: string | null | undefined): boolean {
  const e = String(edition ?? "").trim();
  return e !== "" && e !== "internal";
}

/* ───────────── ניקוי ───────────── */

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const URL_RE = /\bhttps?:\/\/[^\s)"'<>]+/gi;
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
/** מזהה פנימי בסגנון "wo-1a2b3c4d" / "gmail-x…": קידומת קצרה ואחריה גיבוב */
const INTERNAL_ID = /\b[a-z]{1,8}[-_][0-9a-f]{8,}\b/gi;
const DATE = /^\d{4}-\d{2}-\d{2}$|^\d{1,2}[./]\d{1,2}[./]\d{2,4}$/;
const PHONE_CAND = /\+?\d[\d\s().-]{6,}\d/g;
const NINE = /(?<![\d.])\d{9}(?![\d.])/g;
const LONG = /(?<![\d.])\d{7,}(?![\d.])/g;
const CURRENCY = "₪|\\$|€|£|฿|₹|ש[\"״]ח|שקל(?:ים)?|NIS|ILS|USD|EUR|GBP|THB|INR|Rs\\.?|baht|rupees?|dollars?|euros?";
const AMOUNT = "\\d[\\d,]*(?:\\.\\d+)?";
const PRICE_BEFORE = new RegExp(`(?:${CURRENCY})\\s?${AMOUNT}`, "gi");
const PRICE_AFTER = new RegExp(`${AMOUNT}\\s?(?:${CURRENCY})`, "gi");
const PRICE_WORD = new RegExp(`(?:מחיר|עלות|price|cost|ราคา|कीमत|दाम)\\s*[:=]?\\s*${AMOUNT}`, "gi");
const ADDRESS_HE = /(?:רחוב|רח['׳]|שד['׳]|שדרות|דרך|סמטת|כתובת)\s*[:]?\s*[֐-׿"'׳״\w-]+(?:\s+[֐-׿"'׳״\w-]+){0,3}\s+\d+[א-ת]?/g;
const ADDRESS_EN = /\b\d+[a-z]?\s+(?:[A-Z][\w'-]*\s+){1,3}(?:Street|St\.?|Road|Rd\.?|Avenue|Ave\.?|Boulevard|Blvd\.?|Lane|Ln\.?|Drive|Dr\.?|Way)\b/g;
const ADDRESS_LINE = /\b(?:address|ที่อยู่|पता)\s*[:=]\s*[^\n,;]+/gi;

/**
 * טקסט לפני שהוא יוצא ל־AI או למייל: מייל → [email], טלפון → [phone], ת"ז / 9 ספרות → [id], מספר ארוך → [n], מחיר → [price],
 * כתובת → [address], כתובת אתר → [link], מזהה פנימי → [id]. השפה עצמה נשארת (העוזר צריך להבין את השאלה). חותך ל־max.
 */
export function redact(text: unknown, max = MAX_TEXT): string {
  let s = typeof text === "string" ? text : text == null ? "" : String(text);
  s = s
    .replace(URL_RE, "[link]")
    .replace(EMAIL, "[email]")
    .replace(UUID, "[id]")
    .replace(INTERNAL_ID, "[id]")
    .replace(ADDRESS_LINE, (m) => `${m.split(/[:=]/)[0]}: [address]`)
    .replace(ADDRESS_HE, "[address]")
    .replace(ADDRESS_EN, "[address]")
    .replace(PRICE_WORD, "[price]")
    .replace(PRICE_BEFORE, "[price]")
    .replace(PRICE_AFTER, "[price]")
    .replace(PHONE_CAND, (m) => {
      const digits = m.replace(/\D/g, "").length;
      if (DATE.test(m.trim())) return m;
      return digits >= 9 && digits <= 15 ? "[phone]" : m;
    })
    .replace(NINE, "[id]")
    .replace(LONG, "[n]");
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** שמות שדות שלא יוצאים בכלל, גם אחרי ניקוי */
const SECRET_KEY = /pass|secret|token|key|cookie|auth|email|mail|phone|tel|address|addr|price|cost|amount|tax|id_?number|national|card|iban|bank/i;

/** אובייקט הקשר: כל מחרוזת עוברת redact, שדות "רגישים" נזרקים, עומק 4 ועד 40 שדות בכל רמה */
export function redactDeep(value: unknown, depth = 0): unknown {
  if (depth > 4) return null;
  if (typeof value === "string") return redact(value, 400);
  if (typeof value === "number" || typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) return value.slice(0, 40).map((v) => redactDeep(v, depth + 1));
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>).slice(0, 40)) {
      if (SECRET_KEY.test(k)) continue;
      out[k] = redactDeep(v, depth + 1);
    }
    return out;
  }
  return null;
}

/* ───────────── כפילות ───────────── */

/** אותה תקלה: סוג + מסך + שלב + הטקסט בלי מספרים ורווחים כפולים */
export function fingerprint(kind: string, step: string, what: string, screen = ""): string {
  const norm = String(what ?? "")
    .toLowerCase()
    .replace(/\d+/g, "#")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return `${kind}|${screen}|${step}|${norm}`;
}

/** השעה (UTC) של האירוע: "2026-12-09T14" */
export const hourBucket = (at: Date): string => at.toISOString().slice(0, 13);

/** מפעל (או משתמש באשף לפני שיש מפעל) + טביעה + שעה */
export function dedupeKey(scope: { plantId?: string | null; userId?: string | null }, fp: string, at: Date): string {
  const who = scope.plantId ? `p:${scope.plantId}` : `u:${scope.userId ?? ""}`;
  return `${who}|${fp}|${hourBucket(at)}`;
}

/* ───────────── מתי יוצא מייל ───────────── */

export type PendingIssue = { id: string; plantKey: string; severity: Severity; firstAt: Date };
export type MailItem = { kind: "issue"; ids: string[]; plantKey: string } | { kind: "batch"; ids: string[]; plantKey: string } | { kind: "digest"; ids: string[] };

/**
 * הפניות שעוד לא נשלחו → המיילים שיוצאים עכשיו.
 * • חמורה — מייל משלה, מיד.
 * • רגילות של מפעל — מייל אחד, כשהוותיקה בהן חיכתה BATCH_MINUTES.
 * • עד MAIL_PER_HOUR מיילים בשעה האחרונה (sentLastHour); מה שלא נכנס — תקציר אחד, אם לא יצא תקציר בשעה האחרונה. אחרת — מחכה.
 */
export function planMail(pending: PendingIssue[], opts: { now: Date; sentLastHour: number; digestLastHour: boolean }): MailItem[] {
  const due = opts.now.getTime() - BATCH_MINUTES * 60_000;
  const items: MailItem[] = [];
  const sorted = [...pending].sort((a, b) => a.firstAt.getTime() - b.firstAt.getTime() || a.id.localeCompare(b.id));
  for (const p of sorted) if (p.severity === "high") items.push({ kind: "issue", ids: [p.id], plantKey: p.plantKey });
  const byPlant = new Map<string, PendingIssue[]>();
  for (const p of sorted) if (p.severity !== "high") byPlant.set(p.plantKey, [...(byPlant.get(p.plantKey) ?? []), p]);
  for (const [plantKey, list] of byPlant) if (list[0]!.firstAt.getTime() <= due) items.push({ kind: "batch", ids: list.map((p) => p.id), plantKey });
  const budget = Math.max(0, MAIL_PER_HOUR - opts.sentLastHour);
  if (items.length <= budget) return items;
  const send = items.slice(0, budget);
  const rest = items.slice(budget).flatMap((i) => i.ids);
  if (rest.length && !opts.digestLastHour) send.push({ kind: "digest", ids: rest });
  return send;
}

/* ───────────── תקלה מצב ───────────── */

/** קליטה עם יותר מ־20% שורות שגויות */
export function importStuck(total: number, errorRows: number): boolean {
  return total > 0 && errorRows / total > IMPORT_ERROR_SHARE;
}

/* ───────────── העזרה לכל מסך ───────────── */

/** המסכים שיש להם עזרה משלהם (support.help.<id>); השאר — הכללית */
const HELP_SCREENS: [RegExp, string][] = [
  [/^\/start$/, "start"],
  [/^\/setup\/import/, "import"],
  [/^\/open/, "open"],
  [/^\/release/, "release"],
  [/^\/(centers|queue|station)/, "floor"],
  [/^\/(ship|ship-scan)/, "ship"],
  [/^\/order/, "order"],
  [/^\/manage/, "manage"],
  [/^\/downloads/, "downloads"],
  [/^\/tasks/, "tasks"],
];
/** שלבי האשף שיש להם עזרה משלהם */
export const WIZARD_HELP_STEPS = 11;

/** מפתח העזרה למסך ולשלב: "support.help.start.3", "support.help.floor", "support.help.general" */
export function helpKey(screen: string, step?: number | string | null): string {
  const path = (screen.split("?")[0] || "/").replace(/\/+$/, "") || "/";
  const hit = HELP_SCREENS.find(([re]) => re.test(path))?.[1];
  if (hit === "start") {
    const n = Math.trunc(Number(step));
    return n >= 1 && n <= WIZARD_HELP_STEPS ? `support.help.start.${n}` : "support.help.start";
  }
  return hit ? `support.help.${hit}` : "support.help.general";
}

/** המסך בלי מזהים ופרמטרים (כמו Sentry): "/station/:x" */
export function screenOf(path: string): string {
  const clean = String(path ?? "").split(/[?#]/)[0] || "/";
  return clean
    .split("/")
    .map((part, i) => (i === 0 || !part ? part : /^[a-z][a-z-]{0,31}$/.test(part) ? part : ":x"))
    .join("/")
    .slice(0, 80);
}

/* ───────────── העוזר ───────────── */

/** הקישורים שהעוזר רשאי להציע (מסך + לשונית). כל קישור אחר נזרק */
export const SUPPORT_LINKS = [
  "/start",
  "/",
  "/open",
  "/release",
  "/centers",
  "/order",
  "/ship",
  "/tasks",
  "/downloads",
  "/setup/import",
  "/manage?tab=stages",
  "/manage?tab=printers",
  "/manage?tab=servers",
  "/manage?tab=people",
  "/manage?tab=modules",
] as const;

export type SupportLink = { path: string; label: string };

/** רק קישורים מהרשימה; תווית — אחרי ניקוי, עד 60 תווים; עד 4 */
export function cleanLinks(raw: unknown): SupportLink[] {
  if (!Array.isArray(raw)) return [];
  const out: SupportLink[] = [];
  for (const r of raw) {
    const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
    const path = String(o.path ?? "").trim();
    if (!(SUPPORT_LINKS as readonly string[]).includes(path) || out.some((l) => l.path === path)) continue;
    out.push({ path, label: redact(String(o.label ?? path), 60) || path });
    if (out.length >= 4) break;
  }
  return out;
}

export type ChatTurn = { role: "user" | "assistant"; text: string };

/** השיחה כפי שהדפדפן שלח: רק user / assistant, אחרי ניקוי, 12 אחרונות */
export function cleanHistory(raw: unknown): ChatTurn[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((r) => (r && typeof r === "object" ? (r as Record<string, unknown>) : {}))
    .filter((r) => r.role === "user" || r.role === "assistant")
    .map((r) => ({ role: r.role as ChatTurn["role"], text: redact(r.text) }))
    .filter((r) => r.text)
    .slice(-12);
}

/** סיכום השיחה למייל ולמסך הפניות, בלי קריאה נוספת ל־AI: השאלה הראשונה, האחרונה, והתשובה האחרונה */
export function summarizeConversation(turns: ChatTurn[]): string {
  const users = turns.filter((t) => t.role === "user");
  const lastAnswer = [...turns].reverse().find((t) => t.role === "assistant");
  const parts: string[] = [];
  if (users[0]) parts.push(`Q: ${users[0].text.slice(0, 240)}`);
  if (users.length > 1) parts.push(`Q (last): ${users[users.length - 1]!.text.slice(0, 240)}`);
  if (lastAnswer) parts.push(`A: ${lastAnswer.text.slice(0, 360)}`);
  return parts.join("\n");
}

/** מצב ההתקנה שהעוזר רואה — רק ספירות, שמות תחנות, מצבים ותקלות אחרי ניקוי. בלי מזהים, טלפונים, מיילים, מחירים */
export type SetupState = {
  wizardStep: number | null;
  plantOpen: boolean;
  stations: string[];
  machines: number;
  printers: { total: number; failedLastDay: number };
  servers: { paired: number; helloed: number; silentMinutes: number | null };
  people: number;
  workOrders: number;
  lastErrors: { kind: string; what: string; at: string }[];
};

export type AssistantMode = "chat" | "diagnose";

/** ההוראות לעוזר. אין לו כלים: הוא לא מבצע שום פעולה, רק מסביר ומציע קישור למסך */
export function systemPrompt(lang: SupportLang, mode: AssistantMode): string {
  return [
    "You are the GOLD FLOW support assistant. GOLD FLOW is a production system (MES) for printing and packaging plants: work orders (jobs), stations, machines, pallets, label printers, delivery notes, a setup wizard (/start) and a small Windows program (GOLD FLOW Server) that prints and connects the plant's computers.",
    `Always answer in ${LANG_NAME[lang]}, in short plain sentences a factory manager understands. At most 120 words.`,
    "You NEVER perform, start, schedule or confirm any action. You have no tools and no access to the system. Never say you did, changed, sent, deleted, fixed or opened anything. If the user asks you to do something, explain the steps they can take themselves on the right screen.",
    "Use only the setup state below and general knowledge of the product. Never invent data, numbers, prices, names or settings. Never ask for or repeat passwords, codes, phone numbers, emails or ID numbers. Questions about other plants or other customers: refuse.",
    `You may suggest up to 3 screens, only from this list (exact path): ${SUPPORT_LINKS.join(", ")}.`,
    mode === "diagnose"
      ? "This is a setup diagnosis: look at the setup state and the last errors, name the most likely cause first, then the next concrete step."
      : "If the question is not clear, ask one short question back.",
    "If you cannot solve it, say so and suggest the button 'open a support request' (a person from GOLD FLOW will answer).",
    'Reply with JSON only: {"answer": "<text>", "links": [{"path": "<path from the list>", "label": "<short label in the same language>"}]}',
  ].join("\n");
}

/** ההודעה שמתארת את המצב והמסך (אחרי ניקוי) */
export function contextMessage(state: SetupState, screen: string, step: string): string {
  return `Screen: ${screenOf(screen)}${step ? ` · wizard step ${step}` : ""}\nSetup state (redacted): ${JSON.stringify(redactDeep(state))}`;
}

/** תשובת ה־AI → טקסט וקישורים. JSON שבור — הטקסט כמו שהוא. תמיד אחרי ניקוי, בלי כתובות אתר */
export function parseReply(raw: string): { answer: string; links: SupportLink[] } {
  const text = String(raw ?? "").trim();
  let answer = text;
  let links: SupportLink[] = [];
  const json = text.match(/\{[\s\S]*\}/)?.[0];
  if (json) {
    try {
      const o = JSON.parse(json) as { answer?: unknown; links?: unknown };
      if (typeof o.answer === "string") answer = o.answer;
      links = cleanLinks(o.links);
    } catch {
      // לא JSON — הטקסט כמו שהוא
    }
  }
  return { answer: redact(answer), links };
}
