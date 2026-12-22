/**
 * טופס יצירת הקשר של האתר הציבורי (site/): ולידציה, honeypot והגבלת קצב, ללא תלות בשרת או במסד (נבדק ב־mail-contact-form.test.ts).
 * הבקשה מגיעה מהאתר (Vercel rewrite של /api/contact אל /api/public/contact); השליחה והלוג נכנסים כתלות מבחוץ.
 *
 * לא עושה: לא שומר את ההודעה בשום מקום (רק שורת לוג בלי פרטים), לא מכיר כתובת נמען קבועה (CONTACT_TO_EMAIL מגיע מבחוץ).
 */

export type ContactInput = { name: string; company: string; phone: string; email: string; message: string; consent: boolean; website: string; lang: "he" | "en" };
export type ContactField = "name" | "email" | "phone" | "message" | "consent";
export type ContactResult =
  | { status: 200; body: { ok: true } }
  | { status: 400 | 413 | 415 | 429 | 500 | 503; body: { ok: false; error: "invalid" | "too_large" | "unsupported" | "rate_limited" | "send_failed" | "not_configured"; fields?: ContactField[] } };

export const LIMITS = { name: 120, company: 160, phone: 40, email: 254, message: 4000, body: 16_000 } as const;
const EMAIL = /^[^\s@<>",;]+@[^\s@<>",;]+\.[^\s@<>",;]{2,}$/;
const PHONE = /^[0-9+\-()\s.]{6,40}$/;

/** מסנן תווי בקרה (בלי regex של תווי בקרה); keepNewline משאיר \n ו־\t להודעה */
const stripControl = (v: string, keepNewline: boolean) =>
  Array.from(v)
    .filter((ch) => {
      const c = ch.charCodeAt(0);
      if (keepNewline && (c === 10 || c === 9)) return true;
      return !(c < 32 || c === 127 || c === 0x2028 || c === 0x2029);
    })
    .join("");
/** שורה אחת — כותרות מייל לא יכולות לשאת ירידת שורה */
const oneLine = (v: unknown, max: number) => stripControl(String(v ?? "").replace(/[\r\n\t\u2028\u2029]+/g, " "), false).replace(/\s+/g, " ").trim().slice(0, max);
const multiLine = (v: unknown, max: number) => stripControl(String(v ?? "").replace(/\r\n?/g, "\n"), true).trim().slice(0, max);

export function parseContact(raw: Record<string, unknown>): ContactInput {
  const c = raw.consent;
  return {
    name: oneLine(raw.name, LIMITS.name),
    company: oneLine(raw.company, LIMITS.company),
    phone: oneLine(raw.phone, LIMITS.phone),
    email: oneLine(raw.email, LIMITS.email).toLowerCase(),
    message: multiLine(raw.message, LIMITS.message),
    consent: c === true || c === "true" || c === "on" || c === "1",
    website: oneLine(raw.website, 200),
    lang: raw.lang === "en" ? "en" : "he",
  };
}

/** שדות לא תקינים (ריק = תקין). טלפון לא חובה אבל אם הוזן — תקין */
export function invalidFields(i: ContactInput): ContactField[] {
  const bad: ContactField[] = [];
  if (i.name.length < 2) bad.push("name");
  if (!EMAIL.test(i.email)) bad.push("email");
  if (i.phone && !PHONE.test(i.phone)) bad.push("phone");
  if (i.message.length < 5) bad.push("message");
  if (!i.consent) bad.push("consent");
  return bad;
}

/** חלון הזזה בזיכרון: מספר פניות לכל מקור ולכולם יחד. לכל מופע שרת בנפרד — הגנה מספיקה לטופס, לא מונה גלובלי */
export type Limiter = { take(key: string, now: number): boolean };
export function createLimiter({ perKey = 3, global = 40, windowMs = 3_600_000 }: { perKey?: number; global?: number; windowMs?: number } = {}): Limiter {
  const hits = new Map<string, number[]>();
  const all: number[] = [];
  const fresh = (list: number[], now: number) => {
    while (list.length && list[0] <= now - windowMs) list.shift();
  };
  return {
    take(key, now) {
      fresh(all, now);
      const mine = hits.get(key) ?? [];
      fresh(mine, now);
      if (all.length >= global || mine.length >= perKey) {
        hits.set(key, mine);
        return false;
      }
      mine.push(now);
      all.push(now);
      hits.set(key, mine);
      if (hits.size > 2000) for (const [k, v] of hits) if (!v.length || v[v.length - 1] <= now - windowMs) hits.delete(k);
      return true;
    },
  };
}

/** נמענים מ־CONTACT_TO_EMAIL: כתובות מופרדות בפסיק / רווח, עד 3 */
export function contactRecipients(value: string | undefined): string[] {
  const out: string[] = [];
  for (const part of String(value ?? "").split(/[,;\s]+/)) {
    const a = part.trim().toLowerCase();
    if (a && EMAIL.test(a) && !out.includes(a)) out.push(a);
  }
  return out.slice(0, 3);
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function contactMail(i: ContactInput): { subject: string; text: string; html: string; replyTo: string } {
  const subject = `פנייה מהאתר: ${i.name}${i.company ? ` · ${i.company}` : ""}`.slice(0, 180);
  const rows: [string, string][] = [["שם", i.name], ["חברה", i.company || "—"], ["טלפון", i.phone || "—"], ["אימייל", i.email], ["שפת האתר", i.lang === "en" ? "English" : "עברית"]];
  const text = [...rows.map(([k, v]) => `${k}: ${v}`), "", "הודעה:", i.message, "", `(הלקוח אישר שימוש בפרטים כדי לחזור אליו. השבה: ${i.email})`].join("\n");
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px">${rows.map(([k, v]) => `<p style="margin:4px 0"><b>${esc(k)}:</b> ${esc(v)}</p>`).join("")}<p style="margin:12px 0 4px"><b>הודעה:</b></p><p style="white-space:pre-wrap;margin:0">${esc(i.message)}</p></div>`;
  return { subject, text, html, replyTo: i.email };
}

export type ContactDeps = {
  recipients: string[];
  limiter: Limiter;
  now: () => number;
  /** מפתח המקור (גיבוב IP); ריק — מפתח משותף */
  sourceKey: string;
  send: (to: string[], mail: ReturnType<typeof contactMail>) => Promise<boolean>;
  log: (line: string) => void;
};

/** קורא גוף JSON או טופס; חורג מהגודל — 413. לא מנחש סוגים אחרים */
async function readBody(request: Request): Promise<{ raw: Record<string, unknown> } | { error: 413 | 415 | 400 }> {
  const type = (request.headers.get("content-type") ?? "").toLowerCase();
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > LIMITS.body) return { error: 413 };
  const text = await request.text();
  if (text.length > LIMITS.body) return { error: 413 };
  try {
    if (type.includes("application/json")) {
      const v = JSON.parse(text) as unknown;
      return v && typeof v === "object" && !Array.isArray(v) ? { raw: v as Record<string, unknown> } : { error: 400 };
    }
    if (type.includes("application/x-www-form-urlencoded")) return { raw: Object.fromEntries(new URLSearchParams(text)) };
  } catch {
    return { error: 400 };
  }
  return { error: 415 };
}

export async function handleContact(request: Request, d: ContactDeps): Promise<ContactResult> {
  if (request.method !== "POST") return { status: 415, body: { ok: false, error: "unsupported" } };
  if (!d.recipients.length) {
    d.log("[contact] CONTACT_TO_EMAIL is not set: message refused");
    return { status: 503, body: { ok: false, error: "not_configured" } };
  }
  const body = await readBody(request);
  if ("error" in body) {
    const e = body.error;
    return e === 413 ? { status: 413, body: { ok: false, error: "too_large" } } : e === 415 ? { status: 415, body: { ok: false, error: "unsupported" } } : { status: 400, body: { ok: false, error: "invalid" } };
  }
  const input = parseContact(body.raw);
  // honeypot: אדם לא ממלא את השדה הנסתר. בוט מקבל "הצליח" ושום דבר לא יוצא (ולא נספר מול ההגבלה)
  if (input.website) {
    d.log("[contact] honeypot");
    return { status: 200, body: { ok: true } };
  }
  const bad = invalidFields(input);
  if (bad.length) return { status: 400, body: { ok: false, error: "invalid", fields: bad } };
  if (!d.limiter.take(d.sourceKey || "shared", d.now())) {
    d.log("[contact] rate limited");
    return { status: 429, body: { ok: false, error: "rate_limited" } };
  }
  const ok = await d.send(d.recipients, contactMail(input)).catch(() => false);
  d.log(ok ? "[contact] sent" : "[contact] send failed");
  return ok ? { status: 200, body: { ok: true } } : { status: 500, body: { ok: false, error: "send_failed" } };
}
