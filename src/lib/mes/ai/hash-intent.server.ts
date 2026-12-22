/**
 * בקשה חופשית בדוחות חשבשבת → איזה דוח לפתוח. Grok ישירות ל־xAI (בעלים 2.11: "אין תשתמש כרגע רק בגרוק"), בלי Claude ובלי Vercel AI Gateway.
 * החיבור הישיר ל־Claude שמור בענף hash-claude-direct, ומחכה למפתח ANTHROPIC_API_KEY.
 *
 * ה־AI מקבל רק את מה שהמשתמש הקליד ואת תאריך היום. הוא לא רואה נתונים מחשבשבת ולא מריץ שאילתות — הוא רק בוחר אחד
 * מהדוחות הקבועים של הדף, והדוח רץ אחר כך בהיקף של המשתמש (rules/hash-intent.ts, rules/hash-query.ts).
 */
import { z } from "zod";
import { aiFetch, xaiAvailable } from "./client";
import { cleanIntent, INTENT_REPORTS, INTENT_TABS, type HashIntent } from "@/lib/mes/rules/hash-intent";
import { DOC_GROUP_IDS } from "@/lib/mes/rules/hash-query";

/** המודל של xAI בשם המלא (aiFetch ממיר אותו לשם הישיר) */
export const INTENT_MODEL = "spacexai/grok-4.1-fast-non-reasoning";

const IntentSchema = z.object({
  report: z.enum(INTENT_REPORTS),
  group: z.enum(DOC_GROUP_IDS as [string, ...string[]]).nullable(),
  from: z.string().nullable(),
  to: z.string().nullable(),
  customer: z.string().nullable(),
  item: z.string().nullable(),
  query: z.string().nullable(),
  tab: z.enum(INTENT_TABS).nullable(),
  explanation: z.string(),
});

const SYSTEM = `You turn one request typed by a user of GOLD FLOW (a printing and packaging plant in Israel; the user writes Hebrew) into exactly one report of its read-only Hashavshevet reports page. You never see the data and never answer with numbers yourself: you only choose which report to open, and the page shows it.

Reports (field "report"):
- "docs": a list of documents of one type between two dates, optionally for one customer. Set "group": orders = הזמנות, notes = תעודות משלוח / ת.מ., invoices = חשבוניות, returns = החזרות, credits = זיכויים / חשבוניות זיכוי, quotes = הצעות מחיר. Set "from" and "to" as YYYY-MM-DD.
- "customer": one customer's card. Set "customer" and "tab": orders (default), notes, invoices, items (what the customer buys, last prices), debt (balance, overdue, open invoices, ledger).
- "item": every order of one item code (e.g. BOX1640, SLV180, MY180127, GL-00012). Set "item" exactly as written.
- "balance": how much is left to supply of the LAST order of one item: produced minus delivered ("יתרה לאספקה", "כמה נשאר לספק מ-X"). Set "item" exactly as written, and "customer" only if the request names one. A balance of an item code is this report; a balance of a customer is money, "customer" with tab "debt".
- "supply": ordered versus supplied of ONE customer's open orders, line by line ("מה עוד לספק ל-X", "מה נשאר לספק ל-X", "הזמנות פתוחות של X"). Set "customer"; no item code.
- "debts": balances and overdue amounts of all customers the user may see.
- "customers": the list of customers.
- "search": anything else that names a document number, a customer's order number (PO) or a die: set "query" to that text.
- "agent": the documents of one sales agent between two dates ("דוח מכירות של הסוכן", "כמה מכר", "מכירות של"). Set "customer" to the agent's name exactly as written, or null if none was said. Set "group": sales are invoices. Set "from" and "to" only if the request says a period.
- "unclear": the request is not about these reports, asks to change or send anything, or cannot be understood.

Rules:
- "customer": copy the customer's name or account number exactly as the user wrote it. Do not translate, complete or guess a name.
- Dates relative to today: "החודש" = the 1st of this month to today; "החודש שעבר" = the whole previous month; "השנה" = January 1st to today; "השבוע" = Sunday of this week to today; "רבעון אחרון" = the last three full months. A month name without a year = its most recent occurrence up to today. Nothing before 2020-01-01.
- A period exists only if the request says one. Never invent one: without a period in the words, "from" and "to" are null. A customer with a document type and no period → "customer" with tab orders, notes or invoices; for returns, credits or quotes → "docs" with from = January 1st of this year.
- Questions about how much a customer owes, is late, or their balance → "customer" with tab "debt". A question about all late customers → "debts".
- "query" holds only the number or code itself, in digits, with no words around it. If the request says a number in words, convert it exactly.
- A number is a customer only if the request says so ("לקוח 10611"). Otherwise it is a document number → "search".
- These reports cannot rank, compare, total or filter by city or status: such a request → "unclear". So does any request to send, print, create, change or delete, and a list of customers narrowed by an agent.
- A sales agent mentioned only as background ("הסוכן התקשר, תפתח את הכרטיס של X") is not "agent": the report is what is asked for. Money a customer owes is never "agent".
- Leave every field that does not apply as null.
- "explanation": one short Hebrew sentence saying what will be shown (for "unclear": what can be asked instead).

Examples (today 2026-11-18):
- "הזמנות של דנה מייל" → customer, customer "דנה מייל", tab orders
- "מה החזירו דנה מייל" → docs, group returns, customer "דנה מייל", from 2026-01-01, to 2026-11-18
- "בוא נראה מה דנה מייל הזמינו מאיתנו מאז יולי" → docs, group orders, customer "דנה מייל", from 2026-07-01, to 2026-11-18
- "זיכוי שהוצאנו השבוע" → docs, group credits, from 2026-11-15, to 2026-11-18
- "מה יש בחשבו נית 40655" → search, query "40655"
- "חשבונית ארבעים וחמש אלף מאה ושתיים" → search, query "45102"
- "כמה נשאר לספק מ-BOX1640 בהזמנה האחרונה" → balance, item "BOX1640"
- "מי הלקוח הכי גדול שלנו" → unclear
- "הלקוחות של דני" → unclear
- "אני צריך את מה שמכר דני הסוכן בקיץ" → agent, customer "דני", group invoices, from 2026-06-01, to 2026-08-31
- "תוציא לי לפי סוכן את המכירות" → agent, customer null, group invoices
- "איזה סוכן מכר הכי הרבה" → unclear
- "אפשר לשלוח את חשבונית 38412 ללקוח במייל" → unclear`;

/** כמה לקח, ליומן הבקשות. gatewayMs — רק בשורות ישנות ביומן, מהזמן שבו Claude דרך ה־Gateway נוסה קודם */
export type IntentTimes = { gatewayMs?: number; backupMs?: number };
export type IntentAsk = (text: string, today: string, times?: IntentTimes) => Promise<HashIntent>;

const unavailable = (why: string) => `בקשה חופשית לא זמינה כרגע: Grok ${why}. הדוחות עצמם עובדים — בחרו מהרשימה`;

/** למה xAI סירב, בלי הטקסט של הבקשה: הקוד והודעת השגיאה שלהם (לרוב קרדיט או מפתח), בלי עברית */
async function refusalOf(res: Response): Promise<string> {
  const raw = await res.text().catch(() => "");
  let said = raw;
  try {
    const body = JSON.parse(raw) as { code?: unknown; error?: unknown };
    said = [body.code, typeof body.error === "string" ? body.error : ""].filter(Boolean).join(" ");
  } catch {
    /* לא JSON: תחילת התשובה */
  }
  return said.replace(/[\u0590-\u05ff]+/g, "…").replace(/\s+/g, " ").slice(0, 160);
}

async function askGrok(text: string, today: string): Promise<HashIntent> {
  let res: Response;
  try {
    res = await aiFetch(
      {
        model: INTENT_MODEL,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: `${SYSTEM}\n\nAnswer with one JSON object with exactly these fields: report, group, from, to, customer, item, query, tab, explanation.` },
          { role: "user", content: `היום: ${today} (שעון ישראל)\nהבקשה: ${text}` },
        ],
      },
      { fallbacks: [], direct: true },
    );
  } catch {
    console.warn("[hash-intent] grok: no connection");
    throw new Error(unavailable("לא ענה"));
  }
  if (!res.ok) {
    console.warn(`[hash-intent] grok ${res.status} ${await refusalOf(res)}`);
    throw new Error(unavailable(`סירב (שגיאה ${res.status})`));
  }
  const content = ((await res.json().catch(() => ({}))) as { choices?: { message?: { content?: string } }[] }).choices?.[0]?.message?.content ?? "";
  const json = /\{[\s\S]*\}/.exec(content)?.[0];
  if (json) {
    try {
      return cleanIntent(IntentSchema.parse(JSON.parse(json)), today);
    } catch {
      /* נופל להודעה */
    }
  }
  throw new Error("לא הבנתי את הבקשה. נסחו אותה אחרת");
}

/** Grok מפרש את הבקשה. זורק שגיאה בעברית כשאין חיבור / Grok סירב / התשובה לא בצורה */
export const askGrokForIntent: IntentAsk = async (text, today, times) => {
  if (!xaiAvailable()) throw new Error("בקשה חופשית לא מחוברת באתר: חסר מפתח XAI_API_KEY בהגדרות Vercel");
  const started = Date.now();
  try {
    return await askGrok(text, today);
  } finally {
    if (times) times.backupMs = Date.now() - started;
  }
};

/** לבדיקות: AI מדומה. על globalThis — שרת הפיתוח יכול לטעון את המודול פעמיים */
const slot = globalThis as { __goldIntentAsk?: IntentAsk | null };
export function useIntentAsk(fn: IntentAsk | null) {
  slot.__goldIntentAsk = fn;
}
export function interpretIntent(text: string, today: string, times?: IntentTimes): Promise<HashIntent> {
  return (slot.__goldIntentAsk ?? askGrokForIntent)(text, today, times);
}
