/**
 * העוזר של חלונית העזרה (הבעלים 9.12.2026: "אפשרות חיבור לסוכן AI"). דרך לקוח ה־AI הקיים (ai/client.ts — אותו ספק ואותן הגדרות
 * כמו הקליטה): לשיחה — המודל המהיר והזול; לאבחון התקנה (שלב באשף שנכשל, "בדיקת ההתקנה") — המודל החזק. שניהם ניתנים להחלפה
 * בהגדרות (SUPPORT_CHAT_MODEL / SUPPORT_DIAG_MODEL), כמו XAI_GATE_MODEL.
 *
 * מה יוצא: ההוראות (rules/support.ts systemPrompt), מצב ההתקנה אחרי ניקוי (ספירות, שמות תחנות, שרתים, מדפסות, תקלות אחרונות),
 * המסך, והשיחה — כל טקסט אחרי redact. בלי מזהים, טלפונים, מיילים, מחירים, כתובות. כל קריאה נרשמת ב־support_sent_log כפי שיצאה.
 * העוזר לא מבצע שום פעולה: אין לו כלים (אין tools בבקשה), והתשובה רק טקסט וקישורים מרשימה סגורה (cleanLinks).
 * תקרה: AI_PER_DAY קריאות ביום למפעל (או למשתמש באשף). מעבר — העזרה הכתובה ו"פתיחת פנייה".
 */
import type { Sql } from "@/lib/db";
import {
  AI_PER_DAY,
  contextMessage,
  parseReply,
  redact,
  systemPrompt,
  type AssistantMode,
  type ChatTurn,
  type SupportLang,
  type SupportLink,
} from "@/lib/mes/rules/support";
import { setupState } from "@/lib/mes/support.server";

/** המודלים (השם המלא, aiFetch ממיר לשם הישיר כשאין Gateway) */
export const SUPPORT_CHAT_MODEL = "spacexai/grok-4.1-fast-non-reasoning";
export const SUPPORT_DIAG_MODEL = "grok-4.5";

export function supportModel(mode: AssistantMode): string {
  if (mode === "diagnose") return process.env.SUPPORT_DIAG_MODEL?.trim() || SUPPORT_DIAG_MODEL;
  return process.env.SUPPORT_CHAT_MODEL?.trim() || SUPPORT_CHAT_MODEL;
}

type Fetcher = typeof fetch;
const FETCH_KEY = "__goldSupportAiFetch__";

/** בדיקות: במקום הרשת (גם לשרת שרץ בתוך תהליך הבדיקה — globalThis משותף). null — הרשת */
export function setSupportAiFetcher(fn: Fetcher | null): void {
  const g = globalThis as Record<string, unknown>;
  if (fn) g[FETCH_KEY] = fn;
  else delete g[FETCH_KEY];
}
const stubFetcher = (): Fetcher | undefined => (globalThis as Record<string, unknown>)[FETCH_KEY] as Fetcher | undefined;

export type AskInput = {
  scope: { plantId: string | null; userId: string; wizardStep: number | null };
  question: string;
  history: ChatTurn[];
  screen: string;
  step: string;
  lang: SupportLang;
  mode: AssistantMode;
};

export type AskAnswer = { kind: "answer"; answer: string; links: SupportLink[]; mode: AssistantMode } | { kind: "fallback"; reason: "off" | "budget" | "failed" };

/** כמה קריאות היום (24 שעות) למפעל, או למשתמש באשף שאין לו עוד מפעל */
async function callsToday(sql: Sql, scope: AskInput["scope"], now: Date): Promise<number> {
  const since = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const row = scope.plantId
    ? (await sql<{ n: number }>`select count(*)::int as n from support_sent_log where channel = 'ai' and plant_id = ${scope.plantId} and at > ${since}::timestamptz`)[0]
    : (await sql<{ n: number }>`select count(*)::int as n from support_sent_log where channel = 'ai' and plant_id is null and user_id = ${scope.userId} and at > ${since}::timestamptz`)[0];
  return Number(row?.n ?? 0);
}

/** שאלה לעוזר → תשובה בשפת המשתמש, או "לא זמין" (המסך מציג את העזרה הכתובה ואת "פתיחת פנייה") */
export async function askAssistant(sql: Sql, input: AskInput, now = new Date()): Promise<AskAnswer> {
  const { aiConfigured, aiFetch } = await import("@/lib/mes/ai/client");
  const fetcher = stubFetcher();
  if (!fetcher && !aiConfigured()) return { kind: "fallback", reason: "off" };
  if ((await callsToday(sql, input.scope, now)) >= AI_PER_DAY) return { kind: "fallback", reason: "budget" };
  const state = await setupState(sql, input.scope, now);
  const model = supportModel(input.mode);
  const messages = [
    { role: "system", content: systemPrompt(input.lang, input.mode) },
    { role: "system", content: contextMessage(state, input.screen, input.step) },
    ...input.history.map((t) => ({ role: t.role, content: redact(t.text) })),
    { role: "user", content: redact(input.question) },
  ];
  const body = { model, messages, temperature: 0.2, max_tokens: 600, response_format: { type: "json_object" } };
  // נרשם לפני השליחה: גם קריאה שנכשלה יצאה
  await sql`
    insert into support_sent_log (channel, plant_id, user_id, kind, model, payload)
    values ('ai', ${input.scope.plantId}, ${input.scope.userId}, ${input.mode}, ${model}, ${JSON.stringify(messages)})
  `;
  try {
    const res = await aiFetch(body, { fetcher, signal: AbortSignal.timeout(25_000) });
    if (!res.ok) {
      console.error("[support] ai", res.status);
      return { kind: "fallback", reason: "failed" };
    }
    const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const parsed = parseReply(json.choices?.[0]?.message?.content ?? "");
    if (!parsed.answer.trim()) return { kind: "fallback", reason: "failed" };
    return { kind: "answer", answer: parsed.answer, links: parsed.links, mode: input.mode };
  } catch (e) {
    console.error("[support] ai", e instanceof Error ? e.message : e);
    return { kind: "fallback", reason: "failed" };
  }
}
