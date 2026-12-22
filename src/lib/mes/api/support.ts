/**
 * חלונית העזרה, פניות התמיכה ומסך הפניות של בעל הפלטפורמה (הבעלים 9.12.2026; הכללים: rules/support.ts, השרת: support*.server.ts).
 *
 * הלקוח (מפעל שה־edition שלו אינו 'internal', או משתמש באשף /start):
 * • supportStatus — האם להציג את כפתור העזרה, וכמה תשובות חדשות.
 * • supportPanel — הפניות שלי עם התשובות; supportSeen — סימון שהתשובות נקראו.
 * • askSupport — שאלה לעוזר (לקוח ה־AI הקיים, הקשר מנוקה). העוזר לא מבצע שום פעולה.
 * • openSupportIssue — "פתיחת פנייה", עם השיחה. reportSupportEvent — תקלה שהמסך ראה (שלב באשף, "משהו השתבש", קליטה, חיבור, הדפסה).
 * בעל הפלטפורמה (בעלים של מפעל הבית): platformIssues / platformIssue / answerIssue / resolveIssue — /platform/issues.
 *
 * מפעל פנימי (אות הזהב): status כבוי, ושום דבר לא נשמר ולא נשלח. הודעות למסך: מפתחות "support.err.*".
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import {
  cleanHistory,
  isSupportKind,
  ISSUE_STATUSES,
  MAX_TEXT,
  redact,
  summarizeConversation,
  supportLangOf,
  type AssistantMode,
  type IssueStatus,
  type Severity,
  type SupportKind,
  type SupportLink,
} from "@/lib/mes/rules/support";
import { israelYmd } from "@/lib/mes/rules/dates";
import { MesError, obj, requireMember, settle, str, type Result } from "./core";

const settleSupport = <T>(fn: () => Promise<T>) => settle(fn, "support.err.failed");

/** אירועים שהמסך רשאי לדווח (תקלת שרת ומצבים תקועים — רק השרת) */
const CLIENT_KINDS: SupportKind[] = ["client_error", "wizard_step", "import_failed", "import_errors", "pairing_failed", "test_print_failed", "pallet_print_failed"];
/** כמה דיווחים ממסך למשתמש בשעה (מעבר — נבלעים בשקט) */
const CLIENT_PER_HOUR = 30;
/** issues a person opens by hand, per user per hour; and how many of them may be urgent (mailed at once). release-1209 review: with no cap,
 *  a /start sign-up could spend the platform owner's hourly mail budget with urgent issues */
const USER_ISSUES_PER_HOUR = 6;
const URGENT_PER_HOUR = 2;

async function scopeOrNull(userId: string) {
  const sql = await getSql();
  const { supportScope } = await import("@/lib/mes/support.server");
  return { sql, scope: await supportScope(sql, userId) };
}

async function scopeOrRefuse(userId: string) {
  const { sql, scope } = await scopeOrNull(userId);
  if (!scope) throw new MesError("support.err.off");
  return { sql, scope };
}

/* ───────────── הלקוח ───────────── */

export type SupportStatus = { on: boolean; unread: number };

export const supportStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<SupportStatus>> => {
    return settleSupport(async () => {
      const { sql, scope } = await scopeOrNull(context.userId);
      if (!scope) return { on: false, unread: 0 };
      const row = (await sql<{ n: number }>`
        select count(*)::int as n from support_issues where user_id = ${context.userId} and answered_at is not null and (answer_seen_at is null or answer_seen_at < answered_at)
      `)[0];
      return { on: true, unread: Number(row?.n ?? 0) };
    });
  });

export type SupportMessage = { author: "customer" | "assistant" | "platform" | "system"; body: string; byName: string; at: string };
export type MyIssue = { id: string; kind: string; status: IssueStatus; what: string; screen: string; step: string; answer: string; answeredAt: string; unread: boolean; at: string; messages: SupportMessage[] };

async function messagesOf(sql: Sql, ids: string[]): Promise<Map<string, SupportMessage[]>> {
  const out = new Map<string, SupportMessage[]>();
  if (!ids.length) return out;
  const rows = await sql<{ issue_id: string; author: SupportMessage["author"]; body: string; by_name: string; at: string | Date }>`
    select issue_id, author, body, by_name, at from support_issue_messages where issue_id = any(${ids}::text[]) order by id
  `;
  for (const r of rows) out.set(r.issue_id, [...(out.get(r.issue_id) ?? []), { author: r.author, body: r.body, byName: r.by_name, at: new Date(r.at).toISOString() }]);
  return out;
}

/** הפניות שלי (10 אחרונות), עם התשובות */
export const supportPanel = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ on: boolean; issues: MyIssue[] }>> => {
    return settleSupport(async () => {
      const { sql, scope } = await scopeOrNull(context.userId);
      if (!scope) return { on: false, issues: [] };
      const rows = await sql<{ id: string; kind: string; status: IssueStatus; what: string; screen: string; step: string; answer: string; answered_at: string | Date | null; answer_seen_at: string | Date | null; last_at: string | Date }>`
        select id, kind, status, what, screen, step, answer, answered_at, answer_seen_at, last_at from support_issues
        where user_id = ${context.userId} and (source = 'user' or answered_at is not null or status <> 'resolved')
        order by coalesce(answered_at, last_at) desc limit 10
      `;
      const msgs = await messagesOf(sql, rows.map((r) => r.id));
      return {
        on: true,
        issues: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          status: r.status,
          what: r.what,
          screen: r.screen,
          step: r.step,
          answer: r.answer,
          answeredAt: r.answered_at ? new Date(r.answered_at).toISOString() : "",
          unread: Boolean(r.answered_at && (!r.answer_seen_at || new Date(r.answer_seen_at) < new Date(r.answered_at))),
          at: new Date(r.last_at).toISOString(),
          messages: msgs.get(r.id) ?? [],
        })),
      };
    });
  });

/** התשובות נקראו (פתיחת החלונית) */
export const supportSeen = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ seen: number }>> => {
    return settleSupport(async () => {
      const sql = await getSql();
      const rows = await sql<{ id: string }>`
        update support_issues set answer_seen_at = now() where user_id = ${context.userId} and answered_at is not null and (answer_seen_at is null or answer_seen_at < answered_at) returning id
      `;
      return { seen: rows.length };
    });
  });

export type AskReply = { kind: "answer"; answer: string; links: SupportLink[] } | { kind: "fallback"; reason: "off" | "budget" | "failed" };

/** שאלה לעוזר. mode diagnose — אבחון ההתקנה (המודל החזק); אחרת שיחה (המהיר) */
export const askSupport = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      question: str(o.question, MAX_TEXT),
      history: cleanHistory(o.history),
      screen: str(o.screen, 120),
      step: str(o.step, 20),
      lang: supportLangOf(o.lang),
      mode: (o.mode === "diagnose" ? "diagnose" : "chat") as AssistantMode,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<AskReply>> => {
    return settleSupport(async () => {
      if (!data.question) throw new MesError("support.err.empty");
      const { sql, scope } = await scopeOrRefuse(context.userId);
      const { askAssistant } = await import("@/lib/mes/support-ai.server");
      const r = await askAssistant(sql, { scope, question: data.question, history: data.history, screen: data.screen, step: data.step, lang: data.lang, mode: data.mode });
      return r.kind === "answer" ? { kind: "answer" as const, answer: r.answer, links: r.links } : r;
    });
  });

/** "פתיחת פנייה": מה קרה (במילים של המשתמש) + השיחה עם העוזר. חמורה כשהגיעה משלב שנכשל באשף */
export const openSupportIssue = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      what: str(o.what, MAX_TEXT),
      history: cleanHistory(o.history),
      screen: str(o.screen, 120),
      step: str(o.step, 20),
      lang: supportLangOf(o.lang),
      urgent: o.urgent === true,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settleSupport(async () => {
      const { sql, scope } = await scopeOrRefuse(context.userId);
      const what = data.what || data.history.find((t) => t.role === "user")?.text || "";
      if (!what) throw new MesError("support.err.empty");
      const mine = (
        await sql<{ n: number; high: number }>`
          select count(*)::int as n, count(*) filter (where severity = 'high')::int as high from support_issues
          where user_id = ${context.userId} and source = 'user' and created_at > now() - interval '1 hour'
        `
      )[0];
      if (Number(mine?.n ?? 0) >= USER_ISSUES_PER_HOUR) throw new MesError("support.err.tooMany");
      const urgent = data.urgent && Number(mine?.high ?? 0) < URGENT_PER_HOUR;
      const { captureIssue } = await import("@/lib/mes/support.server");
      const made = await captureIssue(
        {
          kind: "help_request",
          source: "user",
          plantId: scope.plantId,
          userId: scope.userId,
          userName: scope.userName,
          lang: data.lang,
          screen: data.screen,
          step: data.step,
          what,
          conversation: data.history,
          aiSummary: summarizeConversation(data.history),
          severity: (urgent ? "high" : "normal") as Severity,
        },
        { sql },
      );
      if (!made) throw new MesError("support.err.off");
      if (data.what && data.history.length) await sql`insert into support_issue_messages (issue_id, author, body, by_name) values (${made.id}, 'customer', ${redact(data.what)}, ${redact(scope.userName, 80)})`;
      return { id: made.id };
    });
  });

/** תקלה שהמסך ראה. מפעל פנימי — { id: "" } בלי שום שמירה */
export const reportSupportEvent = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      kind: (isSupportKind(o.kind) && CLIENT_KINDS.includes(o.kind) ? o.kind : "client_error") as SupportKind,
      screen: str(o.screen, 120),
      step: str(o.step, 20),
      what: str(o.what, 600),
      errorId: str(o.errorId, 80),
      lang: supportLangOf(o.lang),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string }>> => {
    return settleSupport(async () => {
      const { sql, scope } = await scopeOrNull(context.userId);
      if (!scope) return { id: "" };
      const recent = (await sql<{ n: number }>`select count(*)::int as n from support_issues where user_id = ${context.userId} and last_at > now() - interval '1 hour'`)[0];
      if (Number(recent?.n ?? 0) >= CLIENT_PER_HOUR) return { id: "" };
      const { captureIssue } = await import("@/lib/mes/support.server");
      const made = await captureIssue(
        { kind: data.kind, plantId: scope.plantId, userId: scope.userId, userName: scope.userName, lang: data.lang, screen: data.screen, step: data.step || (scope.wizardStep && data.screen === "/start" ? String(scope.wizardStep) : ""), what: data.what || data.kind, errorId: data.errorId },
        { sql },
      );
      return { id: made?.id ?? "" };
    });
  });

/* ───────────── בעל הפלטפורמה ───────────── */

async function platformOwner(userId: string) {
  const member = await requireMember(userId);
  const sql = await getSql();
  const { isPlatformOwner } = await import("@/lib/mes/support-mail.server");
  if (!(await isPlatformOwner(sql, member))) throw new MesError("support.err.platformOnly");
  // בעל הפלטפורמה קורא בין מפעלים (lib/db-scope.ts — בלי RLS)
  const { bypassScope } = await import("@/lib/db-scope");
  bypassScope();
  return { member, sql };
}

export type PlatformIssueRow = {
  id: string;
  plantId: string;
  plantName: string;
  userName: string;
  kind: string;
  source: "auto" | "user";
  severity: Severity;
  status: IssueStatus;
  screen: string;
  step: string;
  what: string;
  aiSummary: string;
  occurrences: number;
  firstAt: string;
  lastAt: string;
  mailed: boolean;
  answer: string;
};

type IssueDb = {
  id: string;
  plant_id: string | null;
  plant_name: string | null;
  user_name: string;
  kind: string;
  source: "auto" | "user";
  severity: Severity;
  status: IssueStatus;
  screen: string;
  step: string;
  what: string;
  ai_summary: string;
  occurrences: number;
  first_at: string | Date;
  last_at: string | Date;
  mailed_at: string | Date | null;
  answer: string;
};
const toRow = (r: IssueDb): PlatformIssueRow => ({
  id: r.id,
  plantId: r.plant_id ?? "",
  plantName: r.plant_name ?? "",
  userName: r.user_name,
  kind: r.kind,
  source: r.source,
  severity: r.severity,
  status: r.status,
  screen: r.screen,
  step: r.step,
  what: r.what,
  aiSummary: r.ai_summary,
  occurrences: Number(r.occurrences),
  firstAt: new Date(r.first_at).toISOString(),
  lastAt: new Date(r.last_at).toISOString(),
  mailed: Boolean(r.mailed_at),
  answer: r.answer,
});

/** כל הפניות, מסוננות: מצב, מפעל, סוג, חיפוש חופשי. 200 אחרונות */
export const platformIssues = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      status: (ISSUE_STATUSES as string[]).includes(String(o.status)) ? (String(o.status) as IssueStatus) : null,
      plant: str(o.plant, 80),
      kind: isSupportKind(o.kind) ? o.kind : "",
      q: str(o.q, 80),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ rows: PlatformIssueRow[]; plants: { id: string; name: string }[]; open: number }>> => {
    return settleSupport(async () => {
      const { sql } = await platformOwner(context.userId);
      const like = data.q ? `%${data.q.replace(/[%_\\]/g, (c) => `\\${c}`)}%` : "";
      const rows = await sql<IssueDb>`
        select i.id, i.plant_id, p.name as plant_name, i.user_name, i.kind, i.source, i.severity, i.status, i.screen, i.step, i.what, i.ai_summary,
               i.occurrences, i.first_at, i.last_at, i.mailed_at, i.answer
        from support_issues i left join plants p on p.id = i.plant_id
        where (${data.status}::text is null or i.status = ${data.status})
          and (${data.plant} = '' or coalesce(i.plant_id, '') = ${data.plant})
          and (${data.kind} = '' or i.kind = ${data.kind})
          and (${like} = '' or i.what ilike ${like} or i.user_name ilike ${like} or coalesce(p.name, '') ilike ${like})
        order by (i.status = 'open') desc, (i.severity = 'high') desc, i.last_at desc
        limit 200
      `;
      const plants = await sql<{ id: string; name: string }>`
        select distinct p.id, p.name from support_issues i join plants p on p.id = i.plant_id order by p.name
      `;
      const open = (await sql<{ n: number }>`select count(*)::int as n from support_issues where status = 'open'`)[0];
      return { rows: rows.map(toRow), plants, open: Number(open?.n ?? 0) };
    });
  });

/** פנייה אחת, עם השיחה וההקשר */
export const platformIssue = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 40) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ issue: PlatformIssueRow; context: string; messages: SupportMessage[] }>> => {
    return settleSupport(async () => {
      const { sql } = await platformOwner(context.userId);
      const r = (await sql<IssueDb & { context: unknown }>`
        select i.id, i.plant_id, p.name as plant_name, i.user_name, i.kind, i.source, i.severity, i.status, i.screen, i.step, i.what, i.ai_summary,
               i.occurrences, i.first_at, i.last_at, i.mailed_at, i.answer, i.context
        from support_issues i left join plants p on p.id = i.plant_id where i.id = ${data.id}
      `)[0];
      if (!r) throw new MesError("support.err.notFound");
      return { issue: toRow(r), context: JSON.stringify(r.context ?? {}, null, 1), messages: (await messagesOf(sql, [r.id])).get(r.id) ?? [] };
    });
  });

/**
 * תשובה ללקוח: נשמרת בפנייה (הלקוח רואה אותה בחלונית העזרה), והודעה במערכת — משימה למשתמש שפתח (הפעמון), אם הוא חבר במפעל.
 */
export const answerIssue = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 40), text: str(o.text, 4000) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ status: IssueStatus }>> => {
    return settleSupport(async () => {
      const { member, sql } = await platformOwner(context.userId);
      if (!data.text) throw new MesError("support.err.empty");
      const issue = (await sql<{ id: string; plant_id: string | null; user_id: string; what: string }>`select id, plant_id, user_id, what from support_issues where id = ${data.id}`)[0];
      if (!issue) throw new MesError("support.err.notFound");
      await sql`
        update support_issues set answer = ${data.text}, answered_at = now(), answered_by = ${member.displayName}, status = 'answered', updated_at = now() where id = ${issue.id}
      `;
      await sql`insert into support_issue_messages (issue_id, author, body, by_name) values (${issue.id}, 'platform', ${data.text}, ${"GOLD FLOW"})`;
      // ההודעה במערכת: משימה אחת לפנייה (נפתחת מחדש בתשובה נוספת), למשתמש שפתח — רק אם הוא חבר במפעל של הפנייה
      if (issue.plant_id && issue.user_id) {
        const inPlant = (await sql<{ n: number }>`select count(*)::int as n from members where plant_id = ${issue.plant_id} and user_id = ${issue.user_id}`)[0];
        if (Number(inPlant?.n ?? 0) > 0) {
          const today = israelYmd();
          const title = `GOLD FLOW ענו לפנייה שלך · Support answered: ${redact(issue.what, 60)}`;
          const description = `${data.text.slice(0, 1500)}\n\n(עזרה ← הפניות שלי · Help → My requests)`;
          await sql`
            insert into tasks (id, plant_id, title, description, status, priority, assignee_user_id, start_date, due_date, created_by_name)
            values (${`support-answer-${issue.id}`}, ${issue.plant_id}, ${title}, ${description}, 'todo', 'high', ${issue.user_id}, ${today}::date, ${today}::date, 'GOLD FLOW')
            on conflict (id) do update set title = excluded.title, description = excluded.description, status = 'todo', done_at = null, due_date = excluded.due_date, updated_at = now()
          `;
          // תזכורת "היעד היום" — כך הפעמון סופר אותה (api/tasks.ts taskBadge)
          await sql`
            insert into task_reminders (id, plant_id, task_id, remind_days_before)
            select ${crypto.randomUUID()}, ${issue.plant_id}, ${`support-answer-${issue.id}`}, 0
            where not exists (select 1 from task_reminders where task_id = ${`support-answer-${issue.id}`})
          `;
        }
      }
      return { status: "answered" as const };
    });
  });

/** נפתרה (או נפתחה מחדש) */
export const resolveIssue = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 40), reopen: o.reopen === true };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ status: IssueStatus }>> => {
    return settleSupport(async () => {
      const { member, sql } = await platformOwner(context.userId);
      const rows = data.reopen
        ? await sql<{ id: string }>`update support_issues set status = 'open', resolved_at = null, resolved_by = '', updated_at = now() where id = ${data.id} returning id`
        : await sql<{ id: string }>`update support_issues set status = 'resolved', resolved_at = now(), resolved_by = ${member.displayName}, updated_at = now() where id = ${data.id} returning id`;
      if (!rows.length) throw new MesError("support.err.notFound");
      return { status: data.reopen ? ("open" as const) : ("resolved" as const) };
    });
  });
