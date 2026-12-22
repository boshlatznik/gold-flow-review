/**
 * מה יש במייל: הוראה (עצירה / כמות / תאריך / כתובת / שינוי), שאלת סטטוס (פקע או כל העבודות של לקוח),
 * בקשת תזכורת לעובד, הערה לתחנה, או הזמנה חדשה. ומה לא לגעת בו: כוח אדם, שכר, אישי.
 *
 * כללים קבועים תמיד רצים (וזה מה שרץ בבדיקות). אם יש מפתח AI ו־MAIL_AI לא כבוי — המודל משפר את הסיווג.
 * הסיווג רק מציע. ההתאמה לפקע/הזמנה/תחנה נעשית אחר כך מול הנתונים במערכת (ingest.ts).
 *
 * לא עושה: לא קורא לרשת ולא כותב לבסיס הנתונים — רק מסווג טקסט.
 */
import { aiFetch, aiKeyPresent } from "@/lib/mes/ai/client";
import { BUILTIN_CENTERS, CENTERS } from "@/lib/mes/catalog";

export type IntentKind = "instruction" | "station_note" | "reminder" | "status" | "customer_status" | "new_order";
export type Topic = "stop" | "qty" | "date" | "address" | "change" | "";

export type Intent = {
  kind: IntentKind;
  topic: Topic;
  confidence: number;
  /** הטקסט הרלוונטי מהמייל (לא כל המייל) */
  text: string;
  jobNos: string[];
  orderNos: string[];
  /** שם תחנה שהוזכר */
  centerId: string;
};

export type MailInput = { subject: string; body: string; from: string; attachments: { name: string; contentType: string }[] };

// מילים עבריות — כמילה שלמה (גבולות לפי אותיות עבריות; \b של JS לא עובד בעברית, ולכן "שכר" לא נתפס לבד).
// בלי "פרטי": הוא גם "פרטי ההזמנה" / "פרטים" — מייל הזמנה היה נזרק כאישי (14.10.2026)
const SENSITIVE = /משכורת|(?<![א-ת])שכר(?![א-ת])|תלוש|חופש(ה|ות)|ימי מחלה|(?<![א-ת])מחלה(?![א-ת])|גיוס|קורות חיים|פיטור|ראיון עבודה|שימוע|(?<![א-ת])אישי(?![א-ת])|הלוואה|ביטוח בריאות|salary|payroll|payslip|resume|\bcv\b|vacation|sick leave|personal/i;

/** מייל של כוח אדם / שכר / אישי — לא מעבדים אותו בכלל */
export function isSensitive(m: { subject: string; body: string }): boolean {
  return SENSITIVE.test(m.subject) || SENSITIVE.test(m.body.slice(0, 2000));
}

function jobNumbers(text: string): string[] {
  return [...new Set([...text.matchAll(/(?<![\d/])(\d{6}(?:\/[^\s,.;]+)?)(?![\d])/g)].map((m) => m[1]!.replace(/[)\]]+$/, "")))].slice(0, 10);
}

/** מספרי הזמנה בטקסט (נושא / גוף): PO-, SO-, "הזמנה 4500123", "הזמנת רכש", "הזמנת טובין:5327" */
export function orderNumbers(text: string): string[] {
  // PO/SO עם המספר (כמו שנשמר: SO-7781), או "הזמנה 4500123"
  const prefixed = [...text.matchAll(/\b((?:PO|SO)\s?[-#:]?\s?\d[\w-]{2,})/gi)].map((m) => m[1]!.replace(/\s+/g, "").replace(/^(PO|SO)[#:]/i, "$1-"));
  const hebrew = [...text.matchAll(/הזמנ(?:ה|ת רכש|ת טובין)\s*(?:מס(?:פר|׳|')?\s*)?[-#:]?\s*([A-Z]{0,4}-?\d[\w-]{2,})/g)].map((m) => m[1]!);
  return [...new Set([...prefixed, ...hebrew])].slice(0, 10);
}

function centerMentioned(text: string): string {
  const all = [...CENTERS, ...BUILTIN_CENTERS.filter((b) => !CENTERS.some((c) => c.id === b.id))];
  const hits = all.filter((c) => c.name.length >= 2 && text.includes(c.name));
  return hits.length === 1 ? hits[0]!.id : "";
}

function excerpt(body: string, max = 600): string {
  // בלי ציטוט של המייל הקודם בשרשור
  const cut = body.split(/\n(?:-{2,}|_{3,}|From:|מאת:|On .* wrote:|ב־?.* כתב:)/)[0] ?? body;
  return cut.replace(/\s+\n/g, "\n").replace(/[ \t]+/g, " ").trim().slice(0, max);
}

/** סיווג לפי כללים: מהיר, צפוי, ובלי שירות חיצוני */
export function classifyRules(m: MailInput): Intent[] {
  const text = `${m.subject}\n${excerpt(m.body, 2000)}`;
  const jobs = jobNumbers(text);
  const orders = orderNumbers(text);
  const centerId = centerMentioned(text);
  const base = { jobNos: jobs, orderNos: orders, centerId, text: excerpt(m.body) || m.subject };
  const out: Intent[] = [];
  const hasOrderFile = m.attachments.some((a) => /pdf|image/.test(a.contentType) || /\.(pdf|jpe?g|png)$/i.test(a.name));
  if (/הזמנת רכש|הזמנה חדשה|purchase order|\bPO\b/i.test(m.subject) && (hasOrderFile || /כמות|qty|מק"?ט|פריט/i.test(m.body)) && !jobs.length) {
    out.push({ ...base, kind: "new_order", topic: "", confidence: hasOrderFile ? 0.7 : 0.55 });
  }
  if (/מה (ה)?סטטוס|מתי (יהיה|יהיו|זה)? ?מוכן|איפה (זה )?עומד|באיזה שלב|status|when (will|is).*(ready|done)/i.test(text)) {
    const wide = !jobs.length && !orders.length && /כל (ה)?(הזמנות|עבודות)|הזמנות (ה)?פתוחות|עבודות (ה)?פתוחות|all (open )?orders/i.test(text);
    out.push({ ...base, kind: wide ? "customer_status" : "status", topic: "", confidence: 0.65 });
  }
  const topic: Topic = /לעצור|עצרו|לא להמשיך|להפסיק|stop|hold/i.test(text)
    ? "stop"
    : /לשנות (את )?(ה)?כמות|כמות של|במקום \d|qty|quantity/i.test(text)
      ? "qty"
      : /להקדים|לדחות|תאריך (אספקה|משלוח)|עד יום|deadline|deliver(y)? date/i.test(text)
        ? "date"
        : /כתובת (ה)?(אספקה|משלוח)|לשלוח ל(כתובת)?|address/i.test(text)
          ? "address"
          : /לשנות|שינוי|לתקן|change/i.test(text)
            ? "change"
            : "";
  if (topic && (jobs.length || orders.length)) out.push({ ...base, kind: "instruction", topic, confidence: topic === "stop" ? 0.75 : 0.6 });
  if (/להזכיר|תזכורת|תזכירו|remind/i.test(text)) out.push({ ...base, kind: "reminder", topic: "", confidence: 0.6 });
  if (centerId && /שימו לב|הערה|בבקשה|חשוב|note|please/i.test(text) && !out.some((i) => i.kind === "instruction")) {
    out.push({ ...base, kind: "station_note", topic: "", confidence: 0.55 });
  }
  return out;
}

const AI_PROMPT =
  "You read emails sent to Gold Letter (a printing & packaging factory) and suggest actions for production. " +
  "Return JSON only: {\"sensitive\":false,\"intents\":[{\"kind\":\"instruction|station_note|reminder|status|customer_status|new_order\",\"topic\":\"stop|qty|date|address|change|\",\"confidence\":0.0,\"text\":\"short Hebrew summary of what is asked\",\"jobNos\":[],\"orderNos\":[]}]}. " +
  "sensitive=true for HR, salary, personal or recruiting mail. Job numbers are 6 digits (e.g. 241101). " +
  "Only include intents that are really asked. Empty intents if nothing relevant.";

/** סיווג עם AI (אם זמין). נכשל → הכללים. */
export async function classify(m: MailInput): Promise<{ sensitive: boolean; intents: Intent[] }> {
  const rules = classifyRules(m);
  const key = aiKeyPresent();
  if (!key || process.env.MAIL_AI === "off") return { sensitive: isSensitive(m), intents: rules };
  try {
    const res = await aiFetch(
      {
        model: "grok-4.5",
        temperature: 0,
        max_tokens: 700,
        messages: [{ role: "user", content: `${AI_PROMPT}\n\nFrom: ${m.from}\nSubject: ${m.subject}\nAttachments: ${m.attachments.map((a) => a.name).join(", ") || "none"}\n\n${excerpt(m.body, 3000)}` }],
      },
      { signal: AbortSignal.timeout(45000) },
    );
    if (!res.ok) throw new Error(String(res.status));
    const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const raw = body.choices?.[0]?.message?.content ?? "";
    const parsed = JSON.parse(raw.slice(raw.indexOf("{"), raw.lastIndexOf("}") + 1)) as { sensitive?: boolean; intents?: Partial<Intent>[] };
    const kinds: IntentKind[] = ["instruction", "station_note", "reminder", "status", "customer_status", "new_order"];
    const intents = (parsed.intents ?? [])
      .filter((i) => i && kinds.includes(i.kind as IntentKind))
      .map((i) => {
        const text = String(i.text ?? "").slice(0, 600);
        const all = `${m.subject}\n${m.body}`;
        return {
          kind: i.kind as IntentKind,
          topic: (["stop", "qty", "date", "address", "change"].includes(String(i.topic)) ? i.topic : "") as Topic,
          confidence: Math.max(0, Math.min(1, Number(i.confidence ?? 0.5))),
          text: text || excerpt(m.body),
          // מספרים רק אם באמת מופיעים במייל — המודל לא ממציא פקע
          jobNos: (Array.isArray(i.jobNos) ? i.jobNos.map(String) : []).filter((n) => all.includes(n)),
          orderNos: (Array.isArray(i.orderNos) ? i.orderNos.map(String) : []).filter((n) => all.includes(n)),
          centerId: centerMentioned(`${text}\n${all}`),
        };
      });
    return { sensitive: Boolean(parsed.sensitive) || isSensitive(m), intents: intents.length ? intents : rules };
  } catch {
    return { sensitive: isSensitive(m), intents: rules };
  }
}

export { excerpt as mailExcerpt };
