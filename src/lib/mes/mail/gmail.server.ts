/**
 * תיבת Gmail אחת שמרכזת הזמנות (IMAP, imap.gmail.com, App Password). צד שרת בלבד.
 *
 * משיכה (pullGmail), פעם בשעה או מ"משוך עכשיו":
 *   1. רק הודעות שעוד לא נקלטו: UID גדול מהאחרון שנבדק, וכפילות לפי מזהה ההודעה (Message-ID) לא נכנסת שוב.
 *   2. זיהוי הזמנה בקובץ המצורף (PDF / תמונה) או בגוף ההודעה — אותו קורא כמו בקליטת הזמנה מקובץ.
 *   3. בטרנזקציה אחת: ההודעה, כל הקבצים (mail_files) והפריט ב"ממתין לאישור". שום הזמנה לא נפתחת בלי אישור מנהל.
 *   4. רק אחרי שהשמירה הצליחה: תווית "נקלט", ואז העברה לאשפה. שמירה שנכשלה — ההודעה נשארת בתיבה ותיבדק שוב.
 * הסיסמה מוצפנת (secret.server.ts), לא נכתבת ליומן ולא חוזרת למסך.
 */
import { incident, incidentClear } from "@/lib/incidents/hook";
import { ImapFlow } from "imapflow";
import { simpleParser } from "mailparser";
import { getSql, withTransaction } from "@/lib/db";
import type { PulledOrder } from "@/lib/mes/po-read";
import { completeOrder, logMail, orderFromBody, orderFromFile, withMailInstructions } from "./ingest";
import { withItemMemory } from "@/lib/mes/mail/item-memory.server";
import { canonicalCustomer } from "@/lib/mes/mail/customer-resolve.server";
import { duplicateText, findOrderDuplicates, normOrderNo } from "./duplicates";
import { mergeSameOrder, noOrderFileNote, pickOrderFiles, unreadFilesNote } from "./order-files";
import { rankNote } from "@/lib/mes/mail/file-rank";
import { MAIL_TIMEOUTS } from "@/lib/mes/mail/timeouts";
import { rankPdfFiles } from "@/lib/mes/mail/file-rank.server";
import { knownOrder } from "@/lib/mes/mail/order-update.server";
import { autoCloseOn, closeAsDuplicate, closeSureDuplicates, contentKnown } from "@/lib/mes/mail/content-match.server";
import { sureDuplicate } from "@/lib/mes/mail/content-match";
import { saneGateItems } from "@/lib/mes/mail/gate-items";
import { reconcileOpenProposals } from "@/lib/mes/mail/reconcile.server";
import { gateCheck } from "@/lib/mes/rules/po-complete";
import { scoreOrder, type Confidence } from "@/lib/mes/mail/confidence";
import { dieKnown, similarJobs } from "@/lib/mes/mail/thread-jobs.server";
import { readStampNumbers } from "@/lib/mes/mail/artwork-stamp.server";
import { applyThreadReply, threadRoot } from "@/lib/mes/mail/thread-state.server";
import { threadSignal } from "@/lib/mes/mail/thread-state";
import { approvalLanguage, ordersQuantity, replyOwnText } from "@/lib/mes/mail/approval-reply";
import { sentByUs } from "@/lib/mes/mail/outgoing";
import type { OrderUpdate } from "./order-update";
import { orderNumbers } from "./classify";
import { contentKey, SAME_MAIL_DAYS, threadReply } from "./same-mail";
import { earlyRepeat, printsOf, repeatText } from "@/lib/mes/mail/early-dedupe.server";
import type { FilePrint } from "@/lib/mes/mail/fingerprint";
import { openSecret } from "@/lib/mes/mail/secret.server";
import { aiAnswers, fileShape, fileTexts, gateOrder, gateTrouble, loadExamples, type Example, type GateVerdict } from "@/lib/mes/mail/order-gate.server";
import { aiCallCount } from "@/lib/mes/ai/client";
import { AI_DOWN_ALERT_AFTER, noteAiDown, noteAiUp } from "@/lib/mes/mail/ai-down-alert.server";
import { recordRoute, routeMail, routeVerdict, type RouteDecision } from "@/lib/mes/mail/route.server";
import { dieSupplier, dieSupplierMail, mailDieSummary, noteMailDies } from "@/lib/mes/mail/die-mail.server";
import { draftsDocType } from "@/lib/mes/mail/pre-rules";
import { catalogOrders, catalogShadow } from "@/lib/mes/mail/catalog/catalog.server";
import { knownCustomerSender } from "@/lib/mes/mail/pre-rules.server";
import { replyRecipient } from "@/lib/mes/mail/send.server";
import { ringLegacyAgent } from "@/lib/mes/legacy/bell.server";
import { shadowSweep, shadowTriage } from "@/lib/mes/mail/triage-shadow.server";

export const GMAIL_LABEL = "נקלט";
/** כמה ימים מייל שנקלט נשאר ב־Gmail לפני שהוא עובר לאשפה */
export const KEEP_DAYS = 7;
/** כמה הודעות בכל משיכה — הקריאה של קובץ הזמנה איטית, ומשיכה צריכה להסתיים בזמן */
export const PULL_LIMIT = 15;
/**
 * משיכה רק של מיילים שהגיעו ב־5 הימים האחרונים (בעלים 18.11.2026: "תצמצם משיכה רק ל5 ימים אחרונים").
 * אחרי 10 ימים בלי משיכה הצטברו מאות מיילים מאז 7.11. מייל ישן מזה לא נקלט אוטומטית; אם צריך — "זו הזמנה" / קליטה ידנית
 */
export const PULL_SINCE_DAYS = 5;
/**
 * כמה זמן משיכה אחת מתחילה מיילים חדשים. הפונקציה בשרת נעצרת אחרי 300 שניות (vite.config maxDuration), ומשיכה שנקטעה
 * לא רושמת כלום (לא last_uid, לא last_pull_at, לא הכשלון של המייל) — אותו מייל איטי היה נקרא שוב ושוב בלי סוף. אחרי הזמן הזה עוצרים, ונשאר תור
 */
export const PULL_BUDGET_MS = 180_000;
/** קובץ גדול מזה לא נשמר (נרשם בהערה) */
const MAX_FILE = 10_000_000;

export type InboxClient = {
  uidValidity: number;
  /** מזהי ההודעות אחרי afterUid, מהישנה לחדשה */
  listNew(afterUid: number, limit: number): Promise<number[]>;
  fetch(uid: number): Promise<Buffer>;
  /** תווית "נקלט" (ההודעה נשארת בתיבה) */
  label(uid: number, label: string): Promise<void>;
  /** ההודעה לפי Message-ID (null = כבר לא בתיבה) */
  findUid(messageId: string): Promise<number | null>;
  /** לאשפה */
  trash(uid: number): Promise<void>;
  close(): Promise<void>;
};
export type InboxOpener = (address: string, password: string) => Promise<InboxClient>;

/** חיבור אמיתי ל־Gmail. שגיאת התחברות מוחזרת כמו שגוגל ניסח אותה */
export const openGmail: InboxOpener = async (address, password) => {
  const client = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: address, pass: password }, logger: false, emitLogs: false, ...MAIL_TIMEOUTS });
  try {
    await client.connect();
  } catch (error) {
    const e = error as { responseText?: string; message?: string; authenticationFailed?: boolean };
    throw new Error(e.responseText || e.message || "החיבור לגוגל נכשל");
  }
  const lock = await client.getMailboxLock("INBOX");
  const trash = (await client.list()).find((m) => m.specialUse === "\\Trash")?.path ?? "[Gmail]/Trash";
  return {
    uidValidity: Number(client.mailbox ? client.mailbox.uidValidity : 0),
    async listNew(afterUid, limit) {
      // רק מיילים מ־PULL_SINCE_DAYS הימים האחרונים (SINCE לפי תאריך הקבלה בתיבה): צבר ישן לא נמשך
      const since = new Date(Date.now() - PULL_SINCE_DAYS * 86_400_000);
      const found = (await client.search({ uid: `${afterUid + 1}:*`, since }, { uid: true })) || [];
      // "n:*" מחזיר גם את האחרונה כשאין חדשות — מסננים
      return found.filter((uid) => uid > afterUid).sort((a, b) => a - b).slice(0, limit);
    },
    async fetch(uid) {
      const msg = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (!msg || !msg.source) throw new Error(`ההודעה ${uid} לא נמצאה בתיבה`);
      return msg.source;
    },
    async label(uid, label) {
      await client.messageFlagsAdd(String(uid), [label], { uid: true, useLabels: true });
    },
    async findUid(messageId) {
      const found = (await client.search({ header: { "message-id": messageId } }, { uid: true })) || [];
      return found.length ? found[0]! : null;
    },
    async trash(uid) {
      await client.messageMove(String(uid), trash, { uid: true });
    },
    async close() {
      lock.release();
      await client.logout().catch(() => undefined);
    },
  };
};

let opener: InboxOpener = openGmail;
/** לבדיקות: תיבה מדומה במקום Gmail */
export function setInboxOpener(fn: InboxOpener | null) {
  opener = fn ?? openGmail;
}

/** בדיקת התחברות בלבד. ריק = הצליח, אחרת השגיאה מגוגל */
export async function testGmail(address: string, password: string): Promise<string> {
  try {
    const box = await opener(address, password);
    await box.close();
    return "";
  } catch (error) {
    return error instanceof Error ? error.message : "החיבור נכשל";
  }
}

type BoxRow = { id: string; plant_id: string; address: string; status: string; secret_enc: string; last_uid: number; uid_validity: number };
export type PullResult = {
  ran: boolean;
  read: number;
  saved: number;
  duplicates: number;
  failed: number;
  error: string;
  notOrders: number;
  reviewed: number;
  /** ה־AI של השער לא ענה במשיכה הזו: המיילים שצריכים אותו מחכים בתיבה (לא נספרים ככשלון ולא מסומנים "לא הזמנה") */
  aiDown?: boolean;
  /** מיילים שנרשמו בעבר "לא נבדק" כי ה־AI לא החליט, ונבדקו שוב במשיכה הזו */
  rechecked?: number;
  /** תקרת ה־AI היומית של הקליטה נחצתה (mail/intake-ai-budget.server.ts): מיילים חדשים לא נקראו במשיכה הזו */
  aiCapped?: boolean;
  /** ran = false: למה לא נמשך. no-mailbox — אין תיבה מחוברת · running — משיכה אחרת רצה (עד 15 דקות) · not-due — עוד לא עברה שעה (או 2 דקות כשנשאר תור) */
  skipped?: "no-mailbox" | "running" | "not-due";
};

/** ה־AI של השער לא זמין (לא תקלה של המייל הזה): המייל נשאר בתיבה ומחכה, בלי להיספר לקראת "לבדיקה ידנית" */
export class AiUnavailableError extends Error {
  constructor(detail: string) {
    super(`ה־AI לא זמין (${detail}) — המייל נשאר בתיבה וייקרא כשה־AI יחזור`);
    this.name = "AiUnavailableError";
  }
}

/** מה שנצבר במשיכה אחת: כמה מיילים ה־AI החליט עליהם */
type PullCtx = { aiAnswered: number };

/** כמה מיילים שנרשמו "לא נבדק" (ה־AI לא החליט) נבדקים שוב בכל משיכה */
const RECHECK_PER_PULL = 3;

/**
 * משיכה אחת. force = "משוך עכשיו" (לא מחכה לשעה). רק רצה אחת בכל רגע (pull_started_at), ותיבה מנותקת לא נמשכת.
 * התנאים מתי היא בשלה חוזרים ב־rules/legacy-next.ts (mailDueAt): שם נקבע מתי הסוכן פונה שוב. משנים כאן — משנים גם שם.
 */
export async function pullGmail(plantId: string, opts: { force?: boolean; limit?: number; budgetMs?: number; dueAfterMinutes?: number } = {}): Promise<PullResult> {
  const limit = opts.limit ?? PULL_LIMIT;
  // "בשלה" אחרי שעה. רק ה־cron (pullGmailIfDue עם dueAfterMinutes) מקצר את זה, כדי שטיק של 10 דקות שעבר את שער הלילה לא ייתקל ב"עוד לא בשלה" בשניות;
  // משיכה ידנית (force), הסוכן וה־UI לא מעבירים אותו ונשארים על שעה
  const dueMinutes = Number.isFinite(opts.dueAfterMinutes) ? Math.min(60, Math.max(1, Math.floor(opts.dueAfterMinutes as number))) : 60;
  const stopAt = Date.now() + (opts.budgetMs ?? PULL_BUDGET_MS);
  const sql = await getSql();
  const result: PullResult = { ran: false, read: 0, saved: 0, duplicates: 0, failed: 0, error: "", notOrders: 0, reviewed: 0 };
  const claimed = (await sql<BoxRow>`
    update mailboxes set pull_started_at = now()
    where plant_id = ${plantId} and source = 'gmail' and status = 'connected' and secret_enc <> ''
      and (pull_started_at is null or pull_started_at < now() - interval '15 minutes')
      and (${Boolean(opts.force)} or last_pull_at is null or last_pull_at < now() - make_interval(mins => ${dueMinutes})
           or (pull_backlog and last_pull_at < now() - interval '2 minutes'))
    returning id, plant_id, address, status, secret_enc, last_uid, uid_validity
  `)[0];
  if (!claimed) {
    // לא נתפסה: למה — כדי שהיומן של ה־cron יבדיל בין "עוד לא בשלה" ל"תקועה" (mail/cron-pull.server.ts)
    const box = (await sql<{ running: boolean }>`
      select (pull_started_at is not null and pull_started_at >= now() - interval '15 minutes') as running
      from mailboxes where plant_id = ${plantId} and source = 'gmail' and status = 'connected' and secret_enc <> '' order by created_at limit 1
    `)[0];
    result.skipped = !box ? "no-mailbox" : box.running ? "running" : "not-due";
    return result;
  }
  result.ran = true;
  // כמה קריאות למודל המשיכה הזו עשתה (ai/client.ts): נרשם בסוף לתקרה היומית
  const aiBefore = aiCallCount();
  let lastUid = Number(claimed.last_uid) || 0;
  let validity = Number(claimed.uid_validity) || 0;
  let client: InboxClient | null = null;
  let backlog = false;
  // התחברה לגוגל וקראה את רשימת המיילים: משיכה מוצלחת, גם אם מייל אחד נכשל (last_ok_pull_at, ההתראה ב־stale-alert.server.ts)
  let reached = false;
  try {
    client = await opener(claimed.address, openSecret(claimed.secret_enc));
    // התיבה נבנתה מחדש בגוגל: מתחילים מהתחלה (כפילות לפי מזהה ההודעה שומרת שלא ייכנס פעמיים)
    if (client.uidValidity !== validity) {
      validity = client.uidValidity;
      lastUid = 0;
    }
    // הדוגמאות (דחיות ופספוסים) — פעם אחת לכל משיכה
    const examples = await loadExamples(plantId);
    // תקרת העלות היומית של ה־AI (rules/intake-ai-cap.ts): מעליה — בלי קריאות AI במשיכה הזו. מה שבתור ממשיך להתמיין בלי AI
    const { aiCapState } = await import("@/lib/mes/mail/intake-ai-budget.server");
    const capped = (await aiCapState(sql, claimed.plant_id).catch(() => null))?.over === true;
    if (capped) result.aiCapped = true;
    // מה שכבר בתור מלפני השער (למשל התראות שנמשכו): עובר עכשיו דרך xAI, ומה שאינו הזמנה יורד מהתור
    result.reviewed = capped ? 0 : await reviewQueued(claimed, examples);
    // מה שממתין בתור וכבר ודאי שהוא כפילות (הפקע נפתחה ידנית מאז): נסגר לבד (content-match.server.ts)
    await closeSureDuplicates(claimed.plant_id, claimed.id).catch((error: unknown) => {
      console.error(`duplicate sweep failed: ${error instanceof Error ? error.message : String(error)}`);
      return 0;
    });
    // התור מול ההזמנות שכבר נפתחו (reconcile.server.ts, T1): גם פריטים חסומים, גם מספר בכתיב אחר, גם מספר שרק בנושא
    await reconcileOpenProposals(claimed.plant_id, { mailboxId: claimed.id }).catch((error: unknown) => {
      console.error(`queue reconcile failed: ${error instanceof Error ? error.message : String(error)}`);
    });
    await mergeQueuedTwins(claimed.plant_id);
    // מיון אוטומטי במצב צל (triage-shadow.server.ts): מה שממתין בתור ועוד לא נמדד. off — כלום. לא זורק
    await shadowSweep(claimed.plant_id, claimed.id);
    await trashDue(claimed, client);
    // מעל התקרה: המיילים החדשים מחכים בתיבה (לא נקראים, לא נספרים ככשל) עד מחר או עד שמעלים את התקרה
    const uids = capped ? [] : await client.listNew(lastUid, limit);
    reached = true;
    backlog = uids.length >= limit;
    let stuck = false;
    const ctx: PullCtx = { aiAnswered: 0 };
    let aiDownDetail = "";
    for (const uid of uids) {
      if (Date.now() > stopAt) {
        backlog = true;
        break;
      }
      result.read += 1;
      const outcome: Outcome = await ingestOne(claimed, client, uid, examples, undefined, ctx).catch((error: unknown) => ({
        kind: "failed" as const,
        error: error instanceof Error ? error.message : "שגיאה",
        aiDown: error instanceof AiUnavailableError,
      }));
      // ה־AI לא ענה למייל הזה. אם הוא ענה למייל אחר במשיכה הזו, או עונה עכשיו לשאלה קצרה — התקלה במייל עצמו, והוא נספר כרגיל
      // (אחרת מייל אחד שמפיל את הקריאה היה תוקע את התיבה, 14.10). אם לא — ה־AI לא זמין: המייל מחכה, לא נספר, והמשיכה עוצרת כאן
      if (outcome.kind === "failed" && outcome.aiDown && ctx.aiAnswered === 0 && !(await aiAnswers())) {
        result.failed += 1;
        result.error = outcome.error;
        result.aiDown = true;
        aiDownDetail = gateTrouble().detail || outcome.error;
        // the AI does not answer at all: no order mail is read until it does (the owner 10.12.2026: an incident, not a silent wait)
        await incident({ plantId: claimed.plant_id, area: "mail", kind: "ai-down", severity: "high", key: "mail:ai-down", message: `קליטת הזמנות מהמייל עצרה: ה־AI לא עונה (${aiDownDetail})`, fixHint: "בדקו את ספק ה־AI (מפתח, מכסה, Gateway); המיילים מחכים בתיבה וייקלטו כשיחזור" });
        break;
      }
      if (outcome.kind === "failed") {
        result.failed += 1;
        result.error = outcome.error;
        await incident({ plantId: claimed.plant_id, area: "mail", kind: "ingest-failed", severity: "normal", key: "mail:ingest-failed", message: `מייל הזמנה לא נקלט: ${outcome.error}`, fixHint: "ניהול ← תיבת הזמנות: אחרי 3 ניסיונות המייל עובר לבדיקה ידנית" });
        // ההודעה נשארת בתיבה ותיבדק שוב — אבל אחרי 3 כשלונות היא לא תוקעת את התיבה: נרשמת "לבדיקה ידנית" וממשיכים
        if (await failedTooOften(claimed, client, uid, outcome.error)) {
          if (!stuck) lastUid = uid;
          continue;
        }
        stuck = true;
        continue;
      }
      if (outcome.kind === "duplicate") result.duplicates += 1;
      else if (outcome.kind === "not_order") result.notOrders += 1;
      else result.saved += 1;
      if (!stuck) lastUid = uid;
    }
    if (result.aiDown) {
      // 3 משיכות ברצף בלי AI — משימה לבעלים ושורת alert ביומן. עד אז ניסיון חוזר בעוד 2 דקות; אחר כך פעם בשעה, עד שה־AI חוזר
      const streak = await noteAiDown(sql, claimed, aiDownDetail, Math.max(1, uids.length - result.read + 1));
      backlog = streak < AI_DOWN_ALERT_AFTER;
    } else if (!capped) {
      // מה שנרשם "לא נבדק" רק כי ה־AI לא החליט: נבדק שוב עכשיו, כשהוא עונה
      const again = await recheckUnchecked(claimed, client, examples, ctx, stopAt);
      result.rechecked = again.checked;
      result.saved += again.saved;
      result.notOrders += again.notOrders;
      if (again.more) backlog = true;
      if (ctx.aiAnswered > 0) {
        await noteAiUp(sql, claimed);
        // the AI answered again: the intake incident ends ("נפתר" once). Before 14.12.2026 nothing ever cleared mail:ai-down
        await incidentClear(claimed.plant_id, "mail:ai-down", "the AI answered a mail again");
      }
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : "המשיכה נכשלה";
    result.failed += result.failed ? 0 : 1;
  } finally {
    await client?.close().catch(() => undefined);
    await sql`
      update mailboxes set pull_started_at = null, last_pull_at = now(), last_uid = ${lastUid}, uid_validity = ${validity},
             pulled_total = pulled_total + ${result.saved}, failed_total = failed_total + ${result.failed},
             last_error = ${result.error.slice(0, 400)}, last_scan_at = now(), pull_backlog = ${backlog},
             last_ok_pull_at = case when ${reached} then now() else last_ok_pull_at end
      where id = ${claimed.id}
    `;
    const { recordSpend } = await import("@/lib/mes/mail/intake-ai-budget.server");
    await recordSpend(sql, claimed.plant_id, claimed.id, aiCallCount() - aiBefore).catch(() => undefined);
    if (reached) {
      const { closeMailStaleTask } = await import("@/lib/mes/mail/stale-alert.server");
      await closeMailStaleTask(sql, claimed.plant_id, claimed.id).catch(() => undefined);
    }
    await logMail(
      plantId,
      result.error ? "error" : "pull",
      `משיכה מ־Gmail: ${result.read} הודעות · ${result.saved} נקלטו · ${result.notOrders} לא הזמנה (נשארו בתיבה) · ${result.duplicates} כפולות · ${result.failed} נכשלו${result.rechecked ? ` · ${result.rechecked} נבדקו שוב (היו "לא נבדק")` : ""}${result.aiCapped ? " · תקרת ה־AI היומית נחצתה: מיילים חדשים מחכים בתיבה" : ""}${result.error ? ` · ${result.error}` : ""}`,
      { mailboxId: claimed.id },
    );
  }
  // "משוך עכשיו" שהשאיר תור: הסוכן הוא שממשיך לרוקן, ואולי הוא ישן עכשיו. משיכה מהפנייה שלו לא צריכה: התשובה אומרת לו מתי לחזור
  if (opts.force && backlog) ringLegacyAgent(plantId);
  return result;
}

/**
 * הצעות שכבר בתור מאותו מייל שהגיע מכמה תיבות (לפני שהיה זיהוי לפי תוכן): נשארת הראשונה, השאר נדחות כ"כפילות".
 * מחשב גם את מפתח התוכן להודעות שנקלטו בלעדיו.
 */
export async function mergeQueuedTwins(plantId: string): Promise<number> {
  const sql = await getSql();
  const rows = await sql<{ proposal_id: string; message_id: string; subject: string; excerpt: string; attachments: string; content_key: string; from_address: string }>`
    select p.id as proposal_id, m.id as message_id, m.subject, m.excerpt, m.attachments, m.content_key, m.from_address
    from mail_proposals p join mail_messages m on m.id = p.message_id join mailboxes b on b.id = m.mailbox_id
    where p.plant_id = ${plantId} and b.source = 'gmail' and p.kind = 'new_order' and p.status in ('pending', 'blocked')
    order by m.created_at, p.id
  `;
  const first = new Map<string, { from: string }>();
  let merged = 0;
  for (const r of rows) {
    // המפתח מחושב מחדש (גם לשורות ישנות שנשמרו עם המפתח הקודם, שכלל את גוף ההעברה)
    let files: { name?: string; size?: number }[] = [];
    try {
      files = JSON.parse(r.attachments || "[]") as { name?: string; size?: number }[];
    } catch {
      files = [];
    }
    const key = contentKey(r.subject, r.excerpt, files.map((f) => ({ name: f.name ?? "", size: Number(f.size) || 0 })));
    if (key !== r.content_key) await sql`update mail_messages set content_key = ${key} where id = ${r.message_id}`;
    const kept = first.get(key);
    if (!kept) {
      first.set(key, { from: r.from_address });
      continue;
    }
    await sql`
      update mail_proposals set status = 'rejected', decided_by_name = 'מערכת', decided_at = now(),
             reason = ${`כפילות: אותו מייל הגיע גם מ־${kept.from}`}
      where id = ${r.proposal_id} and status in ('pending', 'blocked')
    `;
    await logMail(plantId, "duplicate", `אוחד: אותו מייל מ־${r.from_address} ומ־${kept.from} — נשארה הצעה אחת`, { proposalId: r.proposal_id });
    merged += 1;
  }
  return merged;
}

/** מיילים שנקלטו לפני שבוע ויותר: לאשפה. מה שכבר לא בתיבה (נמחק ידנית) — מסומן ולא נבדק שוב */
async function trashDue(box: BoxRow, client: InboxClient): Promise<number> {
  const sql = await getSql();
  const due = await sql<{ id: string; internet_message_id: string }>`
    select id, internet_message_id from mail_messages
    where plant_id = ${box.plant_id} and mailbox_id = ${box.id} and trashed_at is null and trash_after is not null and trash_after < now()
    order by trash_after limit 25
  `;
  let moved = 0;
  for (const m of due) {
    try {
      const uid = await client.findUid(m.internet_message_id);
      if (uid) {
        await client.trash(uid);
        moved += 1;
      }
      await sql`update mail_messages set trashed_at = now() where id = ${m.id} and plant_id = ${box.plant_id}`;
    } catch {
      // ננסה במשיכה הבאה
    }
  }
  return moved;
}

type Outcome = { kind: "saved" } | { kind: "duplicate" } | { kind: "not_order" } | { kind: "failed"; error: string; aiDown?: boolean };

/** הסימון של מייל שלא נבדק אחרי כמה כשלונות (failedTooOften), ושל כזה שכשל כי ה־AI לא החליט — אלה נבדקים שוב (recheckUnchecked) */
const UNCHECKED = "not_order: לא נבדק — נכשל";
const AI_UNDECIDED = "AI לא";

/**
 * מיילים שנרשמו "לא נבדק — נכשל 3 פעמים" רק כי ה־AI לא החליט (עד 18.11 זה קרה לכל מייל כשה־AI לא היה זמין): נקראים שוב,
 * עד RECHECK_PER_PULL בכל משיכה, מהישן לחדש. הזמנה — נכנסת ל"ממתין לאישור" (כפילות מול הזמנה שנפתחה בינתיים ידנית נחסמת כרגיל);
 * לא הזמנה — הסיבה מתעדכנת. כל מייל נבדק שוב פעם אחת: מה שלא הוכרע מסומן "נבדק שוב". more — נשארו עוד (המשיכה הבאה בעוד 2 דקות).
 */
async function recheckUnchecked(box: BoxRow, client: InboxClient, examples: Example[], ctx: PullCtx, stopAt: number): Promise<{ checked: number; saved: number; notOrders: number; more: boolean }> {
  const sql = await getSql();
  const out = { checked: 0, saved: 0, notOrders: 0, more: false };
  const rows = await sql<{ id: string; internet_message_id: string }>`
    select id, internet_message_id from mail_messages
    where plant_id = ${box.plant_id} and mailbox_id = ${box.id} and state = 'skipped' and skip_reason like ${`${UNCHECKED}%`} and skip_reason like ${`%${AI_UNDECIDED}%`}
      and created_at > now() - interval '45 days'
    order by created_at limit ${RECHECK_PER_PULL + 1}
  `;
  const settle = (id: string, how: string) =>
    sql`update mail_messages set skip_reason = replace(skip_reason, 'לא נבדק — נכשל', ${how}) where id = ${id} and plant_id = ${box.plant_id} and state = 'skipped' and skip_reason like ${`${UNCHECKED}%`}`;
  for (const row of rows.slice(0, RECHECK_PER_PULL)) {
    if (Date.now() > stopAt) return { ...out, more: true };
    const uid = await client.findUid(row.internet_message_id).catch(() => null);
    if (!uid) {
      await settle(row.id, "לא נבדק (כבר לא בתיבה) — נכשל");
      continue;
    }
    try {
      const outcome = await ingestOne(box, client, uid, examples, undefined, ctx, true);
      out.checked += 1;
      if (outcome.kind === "saved") out.saved += 1;
      else if (outcome.kind === "not_order") out.notOrders += 1;
    } catch (error) {
      // ה־AI שוב לא זמין: מפסיקים, והשורות נשארות לפעם הבאה
      if (error instanceof AiUnavailableError) return out;
    }
    // הוכרע (או לא הוכרע גם הפעם): לא נבדק שוב
    await settle(row.id, "נבדק שוב — קודם נכשל");
  }
  out.more = rows.length > RECHECK_PER_PULL;
  return out;
}

/**
 * אילו קבצים של המייל נשמרים. חלק בתוך multipart/related (מוטמע בגוף) נשמר רק כשהוא לא תמונה: תמונה מוטמעת היא חתימה / לוגו.
 * PDF מוטמע ("inline" בתוך related, כמו ש־Outlook שולח) — הזמנה, ונשמר. עד 25.11.2026 הוא נזרק: ההזמנה של לקוח ג PO263183
 * נקלטה בלי הקובץ, "הקובץ לא נמצא" בלחיצה עליו, והקובץ לא נקרא.
 */
export function savedAttachments<T extends { related?: boolean; contentDisposition?: string; contentType?: string; filename?: string }>(attachments: T[]): T[] {
  return attachments.filter((a) => {
    if (!a.related || a.contentDisposition === "attachment") return true;
    const image = /^image\//i.test(String(a.contentType ?? "")) || /\.(jpe?g|png|gif|bmp|webp|tiff?|heic)$/i.test(String(a.filename ?? ""));
    return !image;
  });
}

/**
 * הודעה שנשמרה בלי הקבצים שלה (נקלטה לפני התיקון של savedAttachments): מושכים אותה שוב מהתיבה לפי Message-ID ושומרים את הקבצים
 * שחסרים. רק כשאין להודעה אף קובץ שמור, והתיבה מחוברת; ההודעה נשארת בתיבה שבוע אחרי הקליטה. מחזיר כמה קבצים נשמרו.
 */
export async function refetchMissingFiles(plantId: string, messageRowId: string): Promise<number> {
  const sql = await getSql();
  const m = (await sql<{ id: string; mailbox_id: string; internet_message_id: string; files: number }>`
    select m.id, m.mailbox_id, m.internet_message_id, (select count(*)::int from mail_files f where f.message_id = m.id) as files
    from mail_messages m where m.id = ${messageRowId} and m.plant_id = ${plantId}
  `)[0];
  if (!m || m.files > 0 || !m.internet_message_id || m.internet_message_id.startsWith("uid-")) return 0;
  const box = (await sql<BoxRow>`select id, plant_id, address, status, secret_enc, last_uid, uid_validity from mailboxes where id = ${m.mailbox_id} and plant_id = ${plantId}`)[0];
  if (!box || box.status !== "connected" || !box.secret_enc) return 0;
  const client = await opener(box.address, openSecret(box.secret_enc));
  try {
    const uid = await client.findUid(m.internet_message_id);
    if (!uid) return 0;
    const mail = await simpleParser(await client.fetch(uid));
    const kept = savedAttachments(mail.attachments).filter((f) => f.size <= MAX_FILE);
    if (!kept.length) return 0;
    const { storeMailFile } = await import("@/lib/mes/files/mail-file-store.server");
    for (const f of kept) {
      const data = await storeMailFile(plantId, m.id, f.content, f.contentType);
      await sql`
        -- mail-files-guard: allow — data is what storeMailFile returned (a blob: reference, or base64 when there is no Blob)
        insert into mail_files (id, plant_id, message_id, name, mime, size, data)
        values (${crypto.randomUUID()}, ${plantId}, ${m.id}, ${f.filename ?? "קובץ"}, ${f.contentType}, ${f.size}, ${data})
      `;
    }
    const prints = await printsOf(kept.map((f) => ({ name: f.filename ?? "", mime: f.contentType, size: f.size, content: f.content }))).catch(() => kept.map(() => null));
    const attachmentsJson = JSON.stringify(kept.map((f, i) => ({ name: f.filename ?? "", contentType: f.contentType, size: f.size, ...(prints[i] ? { sha256: prints[i]!.sha256, textSha: prints[i]!.textSha } : {}) })));
    await sql`update mail_messages set attachments = ${attachmentsJson} where id = ${m.id}`;
    await logMail(plantId, "read", `נמשכו שוב מהתיבה ${kept.length} קבצים שלא נשמרו בקליטה: ${kept.map((f) => f.filename ?? "קובץ").join(", ")}`.slice(0, 500), { mailboxId: box.id, messageId: m.id });
    return kept.length;
  } finally {
    await client.close().catch(() => undefined);
  }
}

/**
 * הודעה אחת: קריאה → שמירה בתור (טרנזקציה) → תווית ומחיקה. מחיקה רק אחרי שמירה.
 * recheck — מייל שנרשם "לא נבדק" ונבדק שוב (recheckUnchecked): השורה הישנה מוחלפת במה שהוכרע עכשיו.
 */
async function ingestOne(box: BoxRow, client: InboxClient, uid: number, examples: Example[], forced?: GateVerdict, ctx?: PullCtx, recheck = false): Promise<Outcome> {
  const sql = await getSql();
  const raw = await client.fetch(uid);
  const mail = await simpleParser(raw);
  const messageId = (mail.messageId || `uid-${client.uidValidity}-${uid}`).slice(0, 300);
  const from = (mail.from?.value?.[0]?.address ?? "").toLowerCase();
  const fromName = mail.from?.value?.[0]?.name ?? "";
  const subject = mail.subject ?? "";
  const body = (mail.text ?? "").trim();
  // המיילים הקודמים של השרשור (In-Reply-To / References), והמפתח של השיחה: המייל הראשון בה
  const refs = [...(Array.isArray(mail.references) ? mail.references : mail.references ? [mail.references] : []), mail.inReplyTo ?? ""].filter(Boolean);

  // כבר בתור (נקלטה קודם): לא נכנסת שוב — רק התווית (המחיקה אחרי שבוע, כמו כל מייל שנקלט)
  const seen = (await sql<{ id: string; state: string }>`select id, state from mail_messages where plant_id = ${box.plant_id} and internet_message_id = ${messageId} limit 1`)[0];
  // כבר סומן "לא הזמנה": נשאר בתיבה, לא נבדק שוב
  if (seen && seen.state === "skipped" && !forced && !recheck) return { kind: "not_order" };
  // בדיקה חוזרת: השורה הישנה ("לא נבדק") מוחלפת רק כשיש הכרעה חדשה
  const unchecked = recheck && seen?.state === "skipped" ? seen.id : "";
  // המנהל סימן "זו הזמנה": השורה של "לא הזמנה" מפנה מקום להודעה בתור
  if (seen && seen.state === "skipped" && forced) await sql`delete from mail_messages where id = ${seen.id} and state = 'skipped'`;
  if (seen && seen.state !== "skipped") {
    await client.label(uid, GMAIL_LABEL);
    return { kind: "duplicate" };
  }

  const files = savedAttachments(mail.attachments);
  const notes: string[] = [];
  const kept = files.filter((f) => {
    if (f.size > MAX_FILE) notes.push(`הקובץ ${f.filename ?? ""} גדול מדי ולא נשמר`);
    return f.size <= MAX_FILE;
  });
  // אותו מייל שהועבר גם מתיבה אחרת (office / gil...): נקלט פעם אחת. כאן רק התווית, ונרשם ביומן
  const key = contentKey(subject, body, kept.map((f) => ({ name: f.filename ?? "", size: f.size })));
  // the prints of every kept file (sha256 of the bytes + of the text layer; none for a signature image), stored with the mail below
  const prints: (FilePrint | null)[] = await printsOf(kept.map((f) => ({ name: f.filename ?? "", mime: f.contentType, size: f.size, content: f.content }))).catch(() => kept.map(() => null));
  const orderPrints = prints.filter((p): p is FilePrint => p !== null);
  const attachmentsJson = JSON.stringify(kept.map((f, i) => ({ name: f.filename ?? "", contentType: f.contentType, size: f.size, ...(prints[i] ? { sha256: prints[i]!.sha256, textSha: prints[i]!.textSha } : {}) })));
  if (!forced) {
    const twin = (await sql<{ id: string; from_address: string; state: string }>`
      select id, from_address, state from mail_messages
      where plant_id = ${box.plant_id} and content_key = ${key} and created_at > now() - make_interval(days => ${SAME_MAIL_DAYS})
        and id <> ${unchecked}
      order by created_at limit 1
    `)[0];
    if (twin) {
      await client.label(uid, GMAIL_LABEL).catch(() => undefined);
      await logMail(box.plant_id, "duplicate", `אותו מייל הגיע שוב (מ־${from}, קודם מ־${twin.from_address}): ${subject || "(בלי נושא)"} — נקלט פעם אחת`, { mailboxId: box.id, messageId: twin.id });
      return twin.state === "skipped" ? { kind: "not_order" } : { kind: "duplicate" };
    }
    // INTAKE-E step 1: the same file (sha256 of the bytes), the same document (its text layer) or the same mail (sender + topic + minute)
    // already came in — closed here, before the gate and the reader, so a repeat costs no AI (early-dedupe.server.ts)
    const repeat = await earlyRepeat(box.plant_id, { from, subject, at: mail.date ?? null, prints: orderPrints, body, skipId: unchecked }).catch((error: unknown) => {
      console.error(`early dedupe failed: ${error instanceof Error ? error.message : String(error)}`);
      return null;
    });
    if (repeat) {
      await client.label(uid, GMAIL_LABEL).catch(() => undefined);
      await logMail(box.plant_id, "duplicate", repeatText(repeat, { from, subject }), { mailboxId: box.id, messageId: repeat.messageId, proposalId: repeat.proposalId || undefined });
      return repeat.skipped ? { kind: "not_order" } : { kind: "duplicate" };
    }
    const pdfNames = kept.filter((f) => /pdf/i.test(f.contentType) || /\.pdf$/i.test(f.filename ?? "")).map((f) => f.filename ?? "");
    // תגובה מאוחרת בשרשור שמשנה את מצב ההזמנה (ביטול, בקשה לביטול, לעצור, לשנות, אישור): מעדכנת את הפריט של אותו שרשור
    // (mail/thread-state.server.ts) ולא נזרקת כ"תגובה בשרשור". רק תגובה בלי קובץ PDF — מסמך מתוקן נבדק מול ההזמנה (order-update)
    const isReply = /^\s*(?:fwd?|fw|re|הועבר|השב|תשובה)\s*:/i.test(subject) || refs.length > 0;
    const own = replyOwnText(body);
    // מי כתב את המילים שמעל הציטוט: איש צוות שלנו, גם כשהנושא של השרשור עצמו מתחיל ב־FW (RE: FW: PO262710)
    const byUs = sentByUs(from);
    // "מאושר" של איש צוות שלנו: אישור רק בשרשור שבו הלקוח ביקש אישור לביטול (נבדק מול הפריט)
    // מייל שמביא בעצמו את ההזמנה (מספר הזמנה / מק"ט עם כמות בגוף) אינו "תגובה": הוא נבדק מול ההזמנה כעדכון (order-update)
    const carriesOrder = ordersQuantity(own) && (orderNumbers(own).length > 0 || /מק["״']?ט|item\s*(?:code|no)/i.test(own));
    const signal = isReply && !pdfNames.length && !carriesOrder ? threadSignal(own, byUs) || (byUs && approvalLanguage(own) ? "approved" : "") : "";
    if (signal) {
      const outcome = await applyThreadReply(box.plant_id, { mailboxId: box.id, messageKey: messageId, from, fromName, sender: replyRecipient(from, body), subject, own, at: mail.date ?? null, refs, contentKey: key, byUs }, signal);
      if (outcome.handled) {
        // התגובה עצמה נרשמת (כדי לא לבדוק אותה שוב), עם מה שנעשה
        await sql`
          insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, conversation_id, from_address, from_name,
                                     subject, received_at, excerpt, attachments, state, skip_reason, content_key)
          values (${crypto.randomUUID()}, ${box.plant_id}, ${box.id}, ${`gmail:${messageId}`}, ${messageId}, ${threadRoot(messageId, refs)}, ${from}, ${fromName},
                  ${subject}, ${mail.date ? mail.date.toISOString() : null}, ${own.slice(0, 600)}, '[]', 'skipped', ${`thread: ${outcome.what}`.slice(0, 300)}, ${key})
          on conflict (mailbox_id, graph_id) do nothing
        `;
        await client.label(uid, GMAIL_LABEL).catch(() => undefined);
        return { kind: "duplicate" };
      }
    }
    // תגובה בשרשור של הזמנה שכבר נקלטה (RE: / FW:, בלי PDF חדש) — לא הזמנה חדשה. רק התווית, ונרשם ביומן
    const like = `%${subject.replace(/^\s*((fwd?|fw|re|הועבר|השב|תשובה)\s*:\s*)+/i, "").trim().slice(0, 120)}%`;
    const thread = await sql<{ id: string; subject: string; attachments: string }>`
      select id, subject, attachments from mail_messages
      where plant_id = ${box.plant_id} and state <> 'skipped' and subject ilike ${like} and created_at > now() - interval '30 days'
      order by created_at limit 20
    `;
    if (threadReply(subject, pdfNames, thread)) {
      await client.label(uid, GMAIL_LABEL).catch(() => undefined);
      await logMail(box.plant_id, "duplicate", `תגובה בשרשור של הזמנה שכבר נקלטה (מ־${from}): ${subject} — לא הזמנה חדשה`, { mailboxId: box.id, messageId: thread[0]!.id });
      return { kind: "duplicate" };
    }
  }
  // הניתוב: מי השולח (ספקים ולקוחות) ומה כיוון המסמך — ואז השאלה המתאימה ל־AI (או בלי AI). בלי החלטה — לא לתור ולא מוחקים
  const gateFiles = kept.map((f) => ({ name: f.filename ?? "", mime: f.contentType, size: f.size, content: f.content }));
  // ספק מבלטים (MAVLET / ספק כו): לא הזמנה, בלי AI — מבלטים חדשים שבמייל נכנסים ל"ממתין למבלט" עם משימה
  const sender = replyRecipient(from, body);
  // גם כשהספק בנמענים (קדם דפוס כותב ל־Mavlet) או בשרשור המצוטט
  const recipients = [mail.to, mail.cc].flatMap((a) => (Array.isArray(a) ? a : a ? [a] : [])).flatMap((a) => a.value.map((v) => (v.address ?? "").toLowerCase()));
  const dieThread = !forced && dieSupplierMail({ sender, recipients, body });
  // ה־AI עצמו לא זמין (אין קרדיט / מפתח / לא עונה) — המייל מחכה ולא נספר; תקלה של המייל הזה — נספר כמו קודם (3 פעמים ואז "לבדיקה ידנית")
  const aiSilent = (): Error => {
    const trouble = gateTrouble();
    return trouble.kind === "down" ? new AiUnavailableError(trouble.detail) : new Error("ה־AI לא החליט אם זו הזמנה (לא זמין) — המייל נשאר בתיבה וייבדק שוב");
  };
  // לקוח מוכר שספק המבלטים רק בעותק או בשרשור המצוטט (לקוח ו, wtea.com): קודם נבדק כמו כל מייל של לקוח.
  // הזמנה — נכנסת לתור; לא הזמנה — מסלול ספק המבלטים כמו קודם (המבלטים שבמייל נרשמים)
  const asCustomer = dieThread && !dieSupplier(sender) && (await knownCustomerSender(box.plant_id, sender))
    ? await routeMail(box.plant_id, { from, fromName, subject, body, files: gateFiles }, examples, { refs })
    : undefined;
  if (asCustomer === null) throw aiSilent();
  const dieMail = dieThread && asCustomer?.decision !== "order" ? await dieSupplierRoute(box.plant_id, { sender, subject, body, files: gateFiles }) : null;
  const route = forced ? null : dieMail ?? asCustomer ?? (await routeMail(box.plant_id, { from, fromName, subject, body, files: gateFiles }, examples, { refs }));
  if (!forced && !route) throw aiSilent();
  if (ctx && route?.verdict?.by === "xai") ctx.aiAnswered += 1;
  const verdict = forced ?? routeVerdict(route!);
  if (route) await recordRoute(box.plant_id, messageId, { from, subject }, route);
  // קטלוג הדואר (mail/catalog, שלב הצל): נרשם לצד מה שהוחלט כאן. כשל בו לא עוצר קליטה של מייל
  const toCatalog = async (decided: RouteDecision | null, orderUpdate = false) =>
    catalogShadow(
      box.plant_id,
      messageId,
      { from, subject, body, receivedAt: mail.date ?? null, files: gateFiles.map((f) => ({ name: f.name, mime: f.mime, size: f.size })), texts: await fileTexts(gateFiles).catch(() => []) },
      decided,
      { dieThread: Boolean(dieMail), orderUpdate },
    );
  const skipNotOrder = async (v: GateVerdict): Promise<Outcome> => {
    await toCatalog(route ? { ...route, decision: route.decision === "order" ? "not_order" : route.decision, reason: v.reason, verdict: v } : null);
    if (unchecked) {
      // בדיקה חוזרת שהוכרעה "לא הזמנה": אותה שורה, עם הסיבה של עכשיו
      await sql`update mail_messages set skip_reason = ${`not_order: ${v.reason}`.slice(0, 300)}, content_key = ${key} where id = ${unchecked} and state = 'skipped'`;
      await logMail(box.plant_id, "skip", `נבדק שוב — לא הזמנה (${v.by === "rule" ? "כלל" : "xAI"}): ${subject || "(בלי נושא)"} · מ־${from} · ${v.reason}`, { mailboxId: box.id });
      return { kind: "not_order" };
    }
    // לא הזמנה: נרשם (כדי לא לבדוק שוב וכדי ללמוד אם זה פספוס), לא נכנס לתור ולא נמחק
    await sql`
      insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, conversation_id, from_address, from_name,
                                 subject, received_at, excerpt, attachments, state, skip_reason, content_key)
      values (${crypto.randomUUID()}, ${box.plant_id}, ${box.id}, ${`gmail:${messageId}`}, ${messageId}, ${threadRoot(messageId, refs)}, ${from}, ${fromName},
              ${subject}, ${mail.date ? mail.date.toISOString() : null}, ${body.slice(0, 600)},
              ${attachmentsJson}, 'skipped', ${`not_order: ${v.reason}`.slice(0, 300)}, ${key})
      on conflict (mailbox_id, graph_id) do nothing
    `;
    await logMail(box.plant_id, "skip", `לא הזמנה (${v.by === "rule" ? "כלל" : "xAI"}): ${subject || "(בלי נושא)"} · מ־${from} · ${v.reason}`, { mailboxId: box.id });
    return { kind: "not_order" };
  };
  if (!verdict.isOrder) return skipNotOrder(verdict);
  // זיהוי פרטי ההזמנה לטיוטה — בדיוק המסלול של גרירת קובץ למסך פתיחת ההזמנה; כל PDF בנפרד, פריט משלו בתור
  const drafts = await mailOrders(
    box.plant_id,
    kept.map((f) => ({ name: f.filename ?? "", contentType: f.contentType, content: f.content, inline: Boolean(f.related) })),
    { body, subject, from },
    verdict,
    { reuse: !forced },
  );
  // קורא הקובץ קבע שהקבצים אינם הזמנה של לקוח (הזמנת רכש שלנו לספק, מסמך של ספק, תעודת משלוח שלנו): לא נכנס לתור גם כשהשער
  // אמר "הזמנה". "זו הזמנה" של מנהל — נשאר. קובץ כזה לצד הזמנה אמיתית — רק הוא יורד
  const fileDocs = draftsDocType(forced ? [] : drafts);
  if (fileDocs.rule) {
    if (route) await recordRoute(box.plant_id, messageId, { from, subject }, { ...route, decision: "not_order", reason: fileDocs.rule.reason });
    return skipNotOrder({ ...verdict, isOrder: false, reason: fileDocs.rule.reason, by: "rule", docType: fileDocs.rule.docType });
  }
  // מבלט חדש בהזמנת הלקוח (לא במחסן) — "ממתין למבלט" ומשימה לאשר. כשל כאן לא עוצר את קליטת ההזמנה
  try {
    const lines = drafts.flatMap((d) => [d.order?.notes ?? "", ...(d.order?.lines ?? []).map((l) => `${l.itemCode} ${l.description} ${l.details}`)]);
    const dies = await noteMailDies(box.plant_id, { sender: from, subject, body, files: kept.map((f) => f.filename ?? ""), texts: lines }, "customer");
    const said = mailDieSummary(dies);
    if (said) await logMail(box.plant_id, "die", `${subject || "(בלי נושא)"} · ${said}`, { mailboxId: box.id });
  } catch {
    // ממשיכים בלי
  }
  // ההתאמה לפי מבלט: פעם אחת לכל מייל (אותה תשובה לכל הטיוטות שלו). הקריאה מהתמונה רק כשהטקסט לא הספיק
  let dieFound: Promise<{ known: OrderUpdate | null; note: string }> | null = null;
  const byDieOnce = (customer: string) =>
    (dieFound ??= (async () => {
      const names = [customer, route?.partner && route.partner.role !== "supplier" ? route.partner.name : ""];
      const base = { subject, body, fileNames: kept.map((f) => f.filename ?? ""), refs, texts: await fileTexts(gateFiles).catch(() => [] as string[]) };
      const fromText = await dieKnown(box.plant_id, base, names);
      if (fromText.known || fromText.note) return fromText;
      const stamp = await readStampNumbers(gateFiles);
      return stamp.length ? dieKnown(box.plant_id, { ...base, stamp }, names) : fromText;
    })().catch((error: unknown) => {
      console.error(`die match failed: ${error instanceof Error ? error.message : String(error)}`);
      return { known: null, note: "" };
    }));
  const items: { id: string; order: PulledOrder | null; file: string; ambiguity: string[]; duplicates: Awaited<ReturnType<typeof findOrderDuplicates>>; dup: string; summary: string; known: OrderUpdate | null; confidence: Confidence }[] = [];
  for (const d of drafts) {
    if (fileDocs.drop.has(d)) continue;
    // the customer's item memory (item-memory.server.ts): off — unchanged; shadow — recorded on the read; on — the item code is filled and marked
    let order = await withItemMemory(box.plant_id, d.order);
    const ambiguity = [...notes, ...(order?.layoutNotes ?? [])];
    // השער מנה במייל יותר פריטים ממה שנקלט, והמסמך עצמו לא אמר כמה שורות יש בו (rules/po-complete.ts). רק במייל של הזמנה אחת
    if (order && drafts.length === 1) {
      const counted = gateCheck(order.linesCheck ?? { ok: true, found: order.lines.length, expected: null, by: "", note: "" }, (verdict.items ?? []).length);
      if (counted !== order.linesCheck) {
        order = { ...order, linesCheck: counted };
        if (!counted.ok) ambiguity.push(counted.note);
      }
    }
    // כל פער נרשם ביומן (לקוח, מי קרא, כמה נקלט מול כמה במסמך): כך אפשר לספור שורות שנשמטו בכל יום
    if (order && (order.linesCheck?.ok === false || order.totalsCheck?.ok === false)) {
      const lc = order.linesCheck;
      const tc = order.totalsCheck;
      const said = [lc && !lc.ok ? `${lc.found} מתוך ${lc.expected} שורות (${lc.by})` : "", tc && !tc.ok ? `סכום ${tc.linesTotal} מול ${tc.docTotal} במסמך` : ""].filter(Boolean).join(" · ");
      await logMail(box.plant_id, "incomplete", `קריאה לא שלמה: ${order.customer || from} · ${order.orderNo || "בלי מספר"} · ${order.readBy?.template || order.readBy?.source || "?"} · ${said}`.slice(0, 600), { mailboxId: box.id }).catch(() => undefined);
    }
    if (d.error) ambiguity.push(`${d.file ? `הקובץ ${d.file}: ` : ""}${d.error}`);
    if (!order || (!order.customer && !order.lines.length)) ambiguity.push("לא הצלחתי לקרוא את פרטי ההזמנה — יש להשלים ידנית");
    // לפני כל העתקה או פתיחה: אולי ההזמנה כבר קיימת (פתיחת פק״ע / שחרור / ברצפה)
    const duplicates = await findOrderDuplicates(box.plant_id, order);
    // המספר כבר קיים אצל אותו לקוח: "כבר נפתחה" או עדכון עם ההבדלים, לא כפילות חסומה (order-update.server.ts)
    let known = await knownOrder(box.plant_id, order, { subject, file: d.file });
    // המספר לא נמצא אצלנו: אולי הפקעות נפתחו ידנית מהמייל, ובשדה "הזמנת לקוח" נכתב טקסט חופשי ("a worker mail 12.11") —
    // אותו לקוח, אותם פריטים / מבלט ואותן כמויות (content-match.server.ts)
    if (!known) {
      const found = await contentKnown(box.plant_id, order, { at: mail.date ?? null, from, fromName, subject, body }).catch((error: unknown) => {
        console.error(`content match failed: ${error instanceof Error ? error.message : String(error)}`);
        return { known: null, note: "" };
      });
      known = found.known;
      if (found.note) ambiguity.push(found.note);
    }
    // אין במייל מספר הזמנת לקוח: אולי העבודה כבר פתוחה לפי המבלט — במייל, בשרשור, בשכבת הטקסט של קובץ הגרפיקה, ואם המספר
    // מצויר ולא טקסט — מהחותמת שבתמונה (פריט b2a3a2fa, לקוח ב). פקע פתוחה = "כבר נפתחה"; רק פקעות שהסתיימו = הערה (הזמנה חוזרת?)
    if (!known && !order?.orderNo?.trim()) {
      const found = await byDieOnce(order?.customer ?? "");
      known = found.known;
      if (found.note) ambiguity.push(found.note);
    }
    const dup = known ? "" : duplicateText(duplicates);
    if (dup) ambiguity.push(dup);
    // אין קובץ הזמנה שנקרא, והמספר לא נמצא אצלנו: אולי העבודה כבר קיימת לפי השרשור, המבלט או שם המוצר — הערה למנהל, לא חסימה
    // הלקוח: מה שנקרא מהמייל, וגם הלקוח של השולח (קריאה מגוף המייל לפעמים מנחשת שם שאינו לקוח)
    if (!known && !dup && (!d.file || d.error)) {
      const similar = await similarJobs(box.plant_id, { subject, body, fileNames: kept.map((f) => f.filename ?? ""), refs }, [order?.customer ?? "", route?.partner && route.partner.role !== "supplier" ? route.partner.name : ""]).catch((error: unknown) => {
        console.error(`similar jobs check failed: ${error instanceof Error ? error.message : String(error)}`);
        return "";
      });
      if (similar) ambiguity.push(similar);
    }
    const summary =
      `הזמנה מהמייל${order?.customer ? ` מ${order.customer}` : from ? ` מ־${from}` : ""}${order?.orderNo ? ` · ${order.orderNo}` : ""}${order?.lines.length ? ` · ${order.lines.length} שורות` : ""}` +
      (drafts.length > 1 && d.file ? ` · קובץ ${d.file}` : "");
    // ציון הביטחון (mail/confidence.ts): מרכיבים בעלי שם במקום 0.8 / 0.3. מראה, ממיין ומסנן — לא משנה מה נפתח
    const confidence = scoreOrder({ order, file: d.file, known, duplicates: duplicates.length });
    items.push({ id: crypto.randomUUID(), order, file: d.file, ambiguity, duplicates: known ? [] : duplicates, dup, summary: known?.summary ?? summary, known, confidence });
  }

  // ההזמנה בקטלוג, עם מה שנקרא מהקבצים. "זו הזמנה" של מנהל — הזמנה לפי אדם. מספר שכבר קיים עם שורות אחרות — עדכון הזמנה
  await toCatalog(route ?? { decision: "order", reason: verdict.reason, sender, partner: null, role: "", question: "none", verdict, learned: [] }, items.some((it) => it.known?.kind === "update"));
  await catalogOrders(box.plant_id, messageId, drafts).catch(() => undefined);
  const messageRow = crypto.randomUUID();
  // הקבצים עולים לפני העסקה (מפרט 04, שלב ב): ל־Blob כשיש, ואחרת base64 כמו עד עכשיו (storeMailFile לא מאבד קובץ). בעסקה נכתבות רק ההפניות.
  // הייבוא בתוך הפונקציה (כלל #80 / #83: מודול .server לא נכנס בראש קובץ שהדפדפן מגיע אליו)
  const { storeMailFile, deleteMailFileBlobs } = await import("@/lib/mes/files/mail-file-store.server");
  const stored: string[] = [];
  try {
    for (const f of kept) stored.push(await storeMailFile(box.plant_id, messageRow, f.content, f.contentType));
  } catch (error) {
    await deleteMailFileBlobs(stored).catch(() => 0);
    throw error;
  }
  // הכל או כלום: ההודעה, ההפניות לקבצים והפריטים בתור. נכשל = לא מוחקים מהתיבה, והקבצים שכבר עלו ל־Blob נמחקים (במאמץ; השגיאה נשארת)
  await withTransaction(async (tx) => {
    // בדיקה חוזרת שהוכרעה "הזמנה": השורה של "לא נבדק" מפנה מקום, באותה טרנזקציה (נכשלה השמירה — היא נשארת)
    if (unchecked) await tx`delete from mail_messages where id = ${unchecked} and state = 'skipped'`;
    await tx`
      insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, conversation_id, from_address, from_name,
                                 subject, received_at, excerpt, attachments, state, skip_reason, trash_after, content_key)
      values (${messageRow}, ${box.plant_id}, ${box.id}, ${`gmail:${messageId}`}, ${messageId}, ${threadRoot(messageId, refs)}, ${from}, ${fromName},
              ${subject}, ${mail.date ? mail.date.toISOString() : null}, ${body.slice(0, 6000)},
              ${attachmentsJson}, 'processed', '',
              now() + make_interval(days => ${KEEP_DAYS}), ${key})
    `;
    for (const [i, f] of kept.entries()) {
      await tx`
        -- mail-files-guard: allow — data is what storeMailFile returned (a blob: reference, or base64 when there is no Blob)
        insert into mail_files (id, plant_id, message_id, name, mime, size, data)
        values (${crypto.randomUUID()}, ${box.plant_id}, ${messageRow}, ${f.filename ?? "קובץ"}, ${f.contentType}, ${f.size}, ${stored[i]})
      `;
    }
    for (const it of items) {
      await tx`
        insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, match, ambiguity, status)
        values (${it.id}, ${box.plant_id}, ${messageRow}, ${it.known?.kind ?? "new_order"}, ${it.confidence.score}, ${it.summary.slice(0, 600)},
                ${JSON.stringify({ text: body.slice(0, 600), order: it.order, file: it.file, customerNew: false, confidence: it.confidence, duplicates: it.duplicates, ...(it.known ? { update: it.known } : {}), gate: verdict, fileShape: fileShape(kept.map((f) => ({ name: f.filename ?? "", mime: f.contentType }))) })}, '{}', ${it.ambiguity.join(" · ")}, ${it.dup ? "blocked" : "pending"})
      `;
      await tx`
        insert into mail_events (id, plant_id, mailbox_id, message_id, proposal_id, action, detail, user_name)
        values (${crypto.randomUUID()}, ${box.plant_id}, ${box.id}, ${messageRow}, ${it.id}, 'read',
                ${`נקלט מ־Gmail: ${subject || "(בלי נושא)"} · מ־${from} · ${kept.length} קבצים${items.length > 1 ? ` · ${items.length} הזמנות` : ""}`}, '')
      `;
    }
  }).catch(async (error: unknown) => {
    await deleteMailFileBlobs(stored).catch(() => 0);
    throw error;
  });
  // מיון אוטומטי במצב צל (triage-shadow.server.ts): ההחלטה נרשמת עם ההצעה, בלי לפעול. off — שאילתה אחת על המתג. לא זורק
  await shadowTriage(box.plant_id, items.map((it) => it.id));
  // כפילות בביטחון גבוה (אותו מספר ואותן שורות אצל אותו לקוח, או אותה הזמנה לפי התוכן עם הפניה למייל הזה) נסגרת לבד, עם שורה
  // ביומן — לא ממתינה לאדם (בעלים 18.11). מייל שמנהל סימן "זו הזמנה" נשאר בתור
  let closedDuplicates = 0;
  // רק כשהמתג של המפעל דולק (כבוי כברירת מחדל, בעלים 22.11): אחרת הפריט ממתין כ"כבר נפתחה"
  if (!forced && items.some((it) => it.known && sureDuplicate(it.known, it.order)) && (await autoCloseOn(box.plant_id).catch(() => false))) {
    for (const it of items) {
      if (!it.known || !sureDuplicate(it.known, it.order)) continue;
      if (await closeAsDuplicate(box.plant_id, it.id, it.known).catch(() => false)) closedDuplicates += 1;
    }
  }
  // נשמר בתור — תווית "נקלט". ההודעה נשארת בתיבה שבוע ואז עוברת לאשפה (trashDue)
  await client.label(uid, GMAIL_LABEL).catch(() => undefined);
  return items.length > 0 && closedDuplicates === items.length ? { kind: "duplicate" } : { kind: "saved" };
}

export type MailDraft = { order: PulledOrder | null; file: string; error: string };

/**
 * טיוטות ההזמנה ממייל. יש קובץ — רק המסלול של גרירת קובץ למסך פתיחת ההזמנה (orderFromFile → readOrderFileCore):
 * גוף המייל ומה ש־xAI אמר בשער לא מחליפים ולא ממלאים את מה שבקובץ (גוף המייל רק מוסיף הוראות להערות).
 * כמה PDF — כל אחד בנפרד, באותו מסלול; אותו מספר הזמנה בשני קבצים — טיוטה אחת. אין PDF — התמונות (צילום ההזמנה).
 * תמונת חתימה / לוגו וקובץ גרפיקה אינם הזמנה ולא נקראים (order-files.ts). אין קובץ הזמנה — גוף המייל, והחסר מהנושא,
 * מהשולח ומהשער; כשהיו במייל רק לוגו / גרפיקה — עם הערה בתור.
 */
export async function mailOrders(
  plantId: string,
  files: { name: string; contentType: string; content: Buffer; inline?: boolean }[],
  mail: { body: string; subject: string; from: string },
  verdict: GateVerdict,
  opts: { /** a file read before in this plant is not read again (the intake; never "read again") */ reuse?: boolean } = {},
): Promise<MailDraft[]> {
  // אחרי הקריאה ולפני שההצעה נכתבת: הכללים שנלמדו מתיקוני המשרד (שלב B; כבוי כברירת מחדל, בלי מודל, לא זורק)
  const { applyLearnedToDrafts } = await import("@/lib/mes/mail/intake-rules.server");
  return applyLearnedToDrafts(plantId, await readMailOrders(plantId, files, mail, verdict, opts));
}

async function readMailOrders(
  plantId: string,
  files: { name: string; contentType: string; content: Buffer; inline?: boolean }[],
  mail: { body: string; subject: string; from: string },
  verdict: GateVerdict,
  opts: { reuse?: boolean } = {},
): Promise<MailDraft[]> {
  const pick = pickOrderFiles(files);
  // כמה PDF: קודם קובצי ההזמנה, וקובץ שנראה כמו גרפיקה לא נקרא כשיש קובץ אחר (file-rank.ts; ביג בג 32799)
  const rank = pick.pdfs.length > 1 ? await rankPdfFiles(pick.pdfs) : null;
  const chosen = rank ? rank.read : pick.chosen;
  const rankedNote = rank ? rankNote(rank) : "";
  if (chosen.length) {
    const out: MailDraft[] = [];
    for (const f of chosen) {
      try {
        const read = await orderFromFile(plantId, f.content, f.contentType, f.name, { expectOrder: verdict.isOrder, reuse: opts.reuse });
        // הקורא אמר שזו לא הזמנה של לקוח, והשורות נשמרו (order-read.server.ts). נשאר מחוץ לתור, כמו קודם, רק כשגם הקריאה החוזרת
        // אמרה כך, או כשהקורא זיהה מסמך מסוים (הזמנת רכש שלנו / מסמך של ספק) ואף קריאה לא אמרה אחרת. "לא הזמנה" סתם — נכנס עם אזהרה
        if (read.docTypeWarning && (read.disagreement?.confirmed || read.docType === "our_purchase_order" || read.docType === "supplier_document")) throw new Error(read.docTypeWarning);
        out.push({ order: await withMailInstructions(read, mail.body), file: f.name, error: "" });
      } catch (error) {
        // הקובץ לא נקרא (כמו במסך: שגיאה). אין מה להחליף — רק מספר ההזמנה מהנושא ולקוח לפי כתובת השולח (התאמה מדויקת),
        // בלי ניחוש מגוף המייל ובלי הלקוח שהשער "זיהה"
        const bare = await completeOrder(plantId, null, { orderNos: orderNumbers(mail.subject) }, { from: mail.from, body: "" }).catch(() => null);
        out.push({ order: bare, file: f.name, error: error instanceof Error ? error.message : "לא הצלחתי לקרוא את הקובץ" });
      }
    }
    // אותו מספר הזמנה בכמה קבצים — הזמנה אחת; בצילום: עמוד המשך בלי מספר מצטרף לעמוד שלפניו
    const merged = mergeSameOrder(out, normOrderNo, { continuation: !pick.pdfs.length });
    const unread = [unreadFilesNote(pick), rankedNote].filter(Boolean).join(" · ");
    if (unread && merged[0]?.order) merged[0] = { ...merged[0], order: { ...merged[0].order, layoutNotes: [...(merged[0].order.layoutNotes ?? []), unread] } };
    else if (unread && merged[0]) merged[0] = { ...merged[0], error: [merged[0].error, unread].filter(Boolean).join(" · ") };
    return merged;
  }
  let order: PulledOrder | null = null;
  try {
    order = mail.body ? await orderFromBody(mail.body) : null;
    // מספר ההזמנה מהנושא ("הזמנת טובין:5327"), לקוח לפי השולח
    order = await completeOrder(plantId, order, { orderNos: orderNumbers(`${mail.subject}\n${mail.body}`) }, { from: mail.from, body: mail.body });
  } catch {
    order = null;
  }
  // היו קבצים ואף אחד מהם אינו הזמנה (רק לוגו / גרפיקה): נקרא גוף המייל, וההערה מגיעה לתור.
  // רק תמונות חתימה ושורות ההזמנה נקראו מגוף המייל — מייל רגיל עם לוגו בחתימה, בלי הערה
  const noFile = pick.dropped.every((d) => d.why === "logo") && order?.lines.length ? "" : noOrderFileNote(pick);
  // מה שהשער "זיהה" הוא ניחוש: כתובת מייל ואנחנו אינם לקוח, ולקוח קיים מקבל את השם שבכרטיס (בעלים 18.11, D4)
  // כמות של השער שהיא הסכום של המסמך לא נכנסת לשורה (gate-items.ts)
  const guessed = fillFromVerdict(order, { ...verdict, items: saneGateItems(verdict.items ?? [], `${mail.subject}\n${mail.body}`) });
  const filled = await canonicalCustomer(plantId, guessed).catch(() => guessed);
  return [{ order: noFile ? { ...filled, layoutNotes: [...(filled.layoutNotes ?? []), noFile] } : filled, file: "", error: "" }];
}

/** טקסט תנאי הובלה / תשלום (גם כשהמילים נדבקו, "תנאיבאמצעות") — לא שם לקוח */
const TERMS_TEXT = /תנאי\s*(?:ה?הובלה|ה?תשלום|באמצעות)|מטבע\s*משלוח|שיטת\s*תשלום/;

/**
 * מייל בלי קובץ בלבד: מה ש־xAI זיהה (לקוח, מספר, פריטים) ממלא את מה שהקורא לא מצא.
 * "לקוח" שהוא טקסט תנאים — נשאר ריק למילוי ידני.
 */
function fillFromVerdict(order: PulledOrder | null, v: GateVerdict): PulledOrder {
  const base = order ?? ({ customer: "", orderNo: "", lines: [], foreign: false, layoutNotes: [] } as unknown as PulledOrder);
  if (!base.customer && v.customer && !TERMS_TEXT.test(v.customer)) base.customer = v.customer;
  if (!base.orderNo && v.orderNo) base.orderNo = v.orderNo;
  if (!base.lines.length && v.items.length) {
    base.lines = v.items.map((i) => ({ itemCode: i.item || "—", barcode: "", description: "", qty: i.qty, unitPrice: "", due: "", details: "" }));
  }
  return base;
}

/**
 * פריטים שנכנסו לתור לפני שהיה שער (בלי החלטת xAI): עוברים עכשיו דרכו. לא הזמנה — יורד מהתור (נדחה ע״י xAI, לא כדוגמה שלילית).
 * עד 10 בכל משיכה. אין החלטה — נשאר בתור כמו שהוא.
 */
async function reviewQueued(box: BoxRow, examples: Example[]): Promise<number> {
  // כלל לפי לקוח (customer-rules): הודעה מוקדמת שכבר ממתינה בתור (נכנסה לפני הכלל) נדחית על ידי המערכת, עם שורה ביומן
  const { closeQueuedHeadsUps } = await import("@/lib/mes/mail/customer-rules.server");
  const closedHeadsUps = await closeQueuedHeadsUps(box.plant_id, box.id);
  const sql = await getSql();
  const rows = await sql<{ id: string; payload: string; from_address: string; from_name: string; subject: string; excerpt: string; message_id: string }>`
    select p.id, p.payload, m.from_address, m.from_name, m.subject, m.excerpt, m.id as message_id
    from mail_proposals p join mail_messages m on m.id = p.message_id and m.plant_id = ${box.plant_id}
    where p.plant_id = ${box.plant_id} and m.mailbox_id = ${box.id} and p.status in ('pending', 'blocked') and p.kind = 'new_order'
      and coalesce((p.payload::jsonb) -> 'gate', 'null'::jsonb) = 'null'::jsonb
      and coalesce(nullif((p.payload::jsonb) ->> 'gateTriedAt', ''), '1970-01-01T00:00:00Z')::timestamptz < now() - interval '1 hour'
    order by p.created_at
    limit 10
  `;
  // הקבצים נקראים דרך המתאם (base64 או Blob; מפרט 04, שלב ב). הייבוא בתוך הפונקציה (כלל #80 / #83)
  const { loadMailFile } = await import("@/lib/mes/files/mail-file-store.server");
  let done = closedHeadsUps;
  for (const r of rows) {
    // כל ניסיון שער נרשם (gateTriedAt) לפני שהקבצים נקראים: פריט בלי החלטה לא קורא קבצים ולא פונה ל־xAI שוב בכל משיכה, רק פעם בשעה
    const triedAt = new Date().toISOString();
    await sql`update mail_proposals set payload = (coalesce(nullif(payload, ''), '{}')::jsonb || jsonb_build_object('gateTriedAt', ${triedAt}::text))::text where id = ${r.id} and plant_id = ${box.plant_id}`;
    const rowsOfFiles = await sql<{ name: string; mime: string; size: number; data: string }>`select name, mime, size, data from mail_files where message_id = ${r.message_id} and plant_id = ${box.plant_id}`;
    const files: { name: string; mime: string; size: number; content: Buffer }[] = [];
    for (const f of rowsOfFiles) {
      const content = await loadMailFile(f.data);
      if (content) files.push({ name: f.name, mime: f.mime, size: Number(f.size), content });
    }
    const verdict = await gateOrder({ from: r.from_address, fromName: r.from_name, subject: r.subject, body: r.excerpt, files }, examples);
    if (!verdict) continue;
    done += 1;
    const payload = { ...(JSON.parse(r.payload || "{}") as Record<string, unknown>), gateTriedAt: triedAt, gate: verdict };
    if (verdict.isOrder) {
      await sql`update mail_proposals set payload = ${JSON.stringify(payload)} where id = ${r.id} and plant_id = ${box.plant_id}`;
      continue;
    }
    await sql`
      update mail_proposals set payload = ${JSON.stringify(payload)}, status = 'rejected', decided_by_name = 'xAI', decided_at = now(),
             reason = ${`לא הזמנה: ${verdict.reason}`.slice(0, 300)}
      where id = ${r.id} and plant_id = ${box.plant_id} and status in ('pending', 'blocked')
    `;
    await logMail(box.plant_id, "skip", `ירד מהתור (${verdict.by === "rule" ? "כלל" : "xAI"}): ${r.subject || "(בלי נושא)"} · ${verdict.reason}`, { mailboxId: box.id, proposalId: r.id });
  }
  return done;
}

/**
 * "זו הזמנה, פספסת": מייל שהמסנן סימן "לא הזמנה" — דוגמה חיובית ללמידה (שולח, נושא, צורת הקבצים),
 * והמייל נמשך מחדש מהתיבה לתור האישור עם הקבצים שלו. אם כבר לא בתיבה — רק הלמידה.
 */
export async function markMissedOrder(plantId: string, messageRowId: string, userName: string): Promise<{ requeued: boolean; subject: string }> {
  const sql = await getSql();
  const m = (await sql<{ id: string; mailbox_id: string; internet_message_id: string; from_address: string; subject: string; attachments: string; state: string; skip_reason: string }>`
    select id, mailbox_id, internet_message_id, from_address, subject, attachments, state, skip_reason from mail_messages where id = ${messageRowId} and plant_id = ${plantId}
  `)[0];
  if (!m || m.state !== "skipped") throw new Error("המייל לא נמצא ברשימת מה שסונן");
  // כלל סינון שבמסד סגר את המייל הזה, והוא הזמנה: הכלל מסומן, ובפעם השנייה נכבה לבד (mail-rules.server.ts)
  const { noteRuleMiss } = await import("@/lib/mes/mail/mail-rules.server");
  const flagged = await noteRuleMiss(plantId, m.skip_reason, m.subject, userName).catch(() => "");
  if (flagged) await logMail(plantId, "rule", flagged, { mailboxId: m.mailbox_id });
  let files: { name?: string; contentType?: string }[] = [];
  try {
    files = JSON.parse(m.attachments || "[]") as { name?: string; contentType?: string }[];
  } catch {
    files = [];
  }
  await sql`
    insert into mail_examples (id, plant_id, kind, message_id, sender, subject, file_shape, note)
    values (${crypto.randomUUID()}, ${plantId}, 'positive', ${m.internet_message_id}, ${m.from_address}, ${m.subject.slice(0, 200)},
            ${fileShape(files.map((f) => ({ name: f.name ?? "", mime: f.contentType ?? "" })))}, ${`סומן "זו הזמנה" על ידי ${userName}`})
    on conflict (plant_id, message_id, kind) do nothing
  `;
  const box = (await sql<BoxRow>`select id, plant_id, address, status, secret_enc, last_uid, uid_validity from mailboxes where id = ${m.mailbox_id}`)[0];
  let requeued = false;
  if (box && box.status === "connected" && box.secret_enc) {
    const client = await opener(box.address, openSecret(box.secret_enc));
    try {
      const uid = await client.findUid(m.internet_message_id);
      if (uid) {
        const forced: GateVerdict = { isOrder: true, reason: `המנהל סימן "זו הזמנה" (${userName})`, customer: "", orderNo: "", items: [], by: "rule" };
        const outcome = await ingestOne(box, client, uid, [], forced);
        requeued = outcome.kind === "saved";
      }
    } finally {
      await client.close().catch(() => undefined);
    }
  }
  await logMail(plantId, "learn", `למידה: "${m.subject || "(בלי נושא)"}" מ־${m.from_address} — הזמנה שסוננה בטעות${requeued ? " · הועבר לתור האישור" : " · המייל כבר לא בתיבה, נשמרה רק הלמידה"}`, { mailboxId: m.mailbox_id }, userName);
  return { requeued, subject: m.subject };
}

/** מה שסונן כ"לא הזמנה" בשבועיים האחרונים — לבדיקה ולסימון "זו הזמנה" */
export async function listFiltered(plantId: string): Promise<{ id: string; from: string; subject: string; receivedAt: string; reason: string }[]> {
  const sql = await getSql();
  const rows = await sql<{ id: string; from_address: string; subject: string; received_at: string | null; skip_reason: string }>`
    select m.id, m.from_address, m.subject, m.received_at::text as received_at, m.skip_reason
    from mail_messages m join mailboxes b on b.id = m.mailbox_id
    where m.plant_id = ${plantId} and b.source = 'gmail' and m.state = 'skipped' and coalesce(m.received_at, now()) > now() - interval '14 days'
    order by m.received_at desc nulls last limit 50
  `;
  return rows.map((r) => ({ id: r.id, from: r.from_address, subject: r.subject, receivedAt: r.received_at ?? "", reason: r.skip_reason.replace(/^not_order:\s*/, "") }));
}

/**
 * מהדופק של הסוכן ומה־cron (/api/control/mail-pull): משיכה רק כשעברה שעה מהקודמת. משיכה קטנה; נשארו עוד — הבאה אחרי 2 דקות.
 * שגיאה לא עוצרת את מי שקרא, אבל נרשמת ביומן השרת וביומן המייל (קודם נבלעה בשקט)
 */
export async function pullGmailIfDue(plantId: string, failure?: { message: string }, opts: { dueAfterMinutes?: number } = {}): Promise<PullResult | null> {
  try {
    return await pullGmail(plantId, { limit: 6, dueAfterMinutes: opts.dueAfterMinutes });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`gmail pull failed: ${message}`);
    if (failure) failure.message = message;
    await logMail(plantId, "error", `משיכה מ־Gmail נכשלה: ${message}`.slice(0, 500)).catch(() => undefined);
    return null;
  }
}

/** מייל מספק מבלטים: המבלטים שבו נרשמים (noteMailDies), וההחלטה "לא הזמנה" — בלי AI */
async function dieSupplierRoute(
  plantId: string,
  mail: { sender: string; subject: string; body: string; files: { name: string; mime: string; size: number; content: Buffer }[] },
): Promise<RouteDecision> {
  const dies = await noteMailDies(plantId, { sender: mail.sender, subject: mail.subject, body: mail.body, files: mail.files.map((f) => f.name), texts: await fileTexts(mail.files) }, "supplier");
  const said = mailDieSummary(dies);
  return {
    decision: "not_order",
    reason: `מייל בשרשור עם ספק מבלטים (${mail.sender})${said ? ` — ${said}` : " — אין מבלט חדש"}`,
    sender: mail.sender,
    partner: null,
    role: "",
    question: "none",
    verdict: null,
    learned: [],
  };
}

/** אחרי כמה כשלונות מייל לא תוקע את התיבה */
export const MAX_MAIL_FAILURES = 3;

/**
 * כשל נוסף במייל: נספר (mail_failures). בפעם השלישית — נרשם "לא נבדק — לבדיקה ידנית" (מופיע ב"סוננו כלא הזמנה",
 * ומשם "זו הזמנה" קולט אותו), והמשיכה ממשיכה הלאה. true = לא לחכות לו יותר.
 */
async function failedTooOften(box: BoxRow, client: InboxClient, uid: number, error: string): Promise<boolean> {
  const sql = await getSql();
  const key = `uid:${client.uidValidity}:${uid}`;
  const row = (await sql<{ attempts: number }>`
    insert into mail_failures (plant_id, mailbox_id, message_key, attempts, last_error)
    values (${box.plant_id}, ${box.id}, ${key}, 1, ${error.slice(0, 300)})
    on conflict (mailbox_id, message_key) do update set attempts = mail_failures.attempts + 1, last_error = excluded.last_error, updated_at = now()
    returning attempts
  `)[0];
  const attempts = Number(row?.attempts ?? 0);
  if (attempts < MAX_MAIL_FAILURES) return false;
  let messageId = `uid-${client.uidValidity}-${uid}`;
  let from = "";
  let fromName = "";
  let subject = "";
  let body = "";
  let date: Date | null = null;
  let files: { name: string; contentType: string; size: number }[] = [];
  try {
    const mail = await simpleParser(await client.fetch(uid));
    messageId = (mail.messageId || messageId).slice(0, 300);
    from = (mail.from?.value?.[0]?.address ?? "").toLowerCase();
    fromName = mail.from?.value?.[0]?.name ?? "";
    subject = mail.subject ?? "";
    body = (mail.text ?? "").trim();
    date = mail.date ?? null;
    files = mail.attachments.map((a) => ({ name: a.filename ?? "", contentType: a.contentType, size: a.size }));
  } catch {
    // גם הקריאה עצמה נכשלת — נרשם עם מה שידוע
  }
  const reason = `not_order: לא נבדק — נכשל ${attempts} פעמים (${error}). לבדיקה ידנית`.slice(0, 300);
  await sql`
    insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, conversation_id, from_address, from_name,
                               subject, received_at, excerpt, attachments, state, skip_reason, content_key)
    values (${crypto.randomUUID()}, ${box.plant_id}, ${box.id}, ${`gmail:${messageId}`}, ${messageId}, '', ${from}, ${fromName},
            ${subject}, ${date ? date.toISOString() : null}, ${body.slice(0, 600)}, ${JSON.stringify(files)}, 'skipped', ${reason},
            ${contentKey(subject, body, files.map((f) => ({ name: f.name, size: f.size })))})
    on conflict (mailbox_id, graph_id) do nothing
  `;
  await logMail(box.plant_id, "skip", `נכשל ${attempts} פעמים, ממשיכים הלאה: ${subject || "(בלי נושא)"} · מ־${from || "?"} · ${error} — לבדיקה ידנית ("זו הזמנה" קולט אותו)`, { mailboxId: box.id });
  return true;
}
