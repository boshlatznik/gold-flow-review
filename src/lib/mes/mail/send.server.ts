/**
 * שליחת מייל מהמערכת (server-only): דרך תיבת ההזמנות ב־Gmail של המפעל (smtp.gmail.com), עם אותה סיסמת אפליקציה.
 * כל מענה ומשוב יוצאים מכאן: בקשות שחזור סיסמה, ותשובות ללקוח מתור האישורים (Re: באותו שרשור).
 * מענה מסומן בכותרת X-Nativ-Ref, כדי שניסיון חוזר יבדוק ב"נשלח" של Gmail ולא ישלח פעמיים.
 *
 * לא עושה: לא שומר את ההודעה ולא שולח בלי תיבה מחוברת (מחזיר שגיאה ברורה).
 */
import nodemailer from "nodemailer";
import { ImapFlow } from "imapflow";
import { getSql } from "@/lib/db";
import { openSecret } from "@/lib/mes/mail/secret.server";
import { MAIL_TIMEOUTS } from "@/lib/mes/mail/timeouts";

export type OutMail = {
  to: string[];
  subject: string;
  text: string;
  html?: string;
  /** מענה בשרשור: Message-ID של ההודעה המקורית */
  inReplyTo?: string;
  /** כתובת למענה (Reply-To), למשל פנייה מהאתר הציבורי */
  replyTo?: string;
  /** מזהה פנימי של המענה (כותרת X-Nativ-Ref) */
  ref?: string;
  /** השם שמופיע כשולח (למשל המנהל ששלח הצעת מחיר). ריק — "GOLD FLOW" */
  fromName?: string;
  /** קבצים מצורפים (למשל מכתב הצעת המחיר כ־PDF) */
  attachments?: { filename: string; content: Buffer; contentType: string }[];
};
type Box = { address: string; password: string };
/** כתובות שהשרת סירב להן: כשרק חלקן נדחו, השליחה לשאר בכל זאת מצליחה */
export type MailSender = (from: Box, mail: OutMail) => Promise<void | { rejected?: unknown[] }>;
export type SentChecker = (from: Box, ref: string) => Promise<boolean>;

export const REF_HEADER = "X-Nativ-Ref";

const gmailSender: MailSender = async (from, mail) => {
  const transport = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user: from.address, pass: from.password }, ...MAIL_TIMEOUTS });
  return transport.sendMail({
    from: `${(mail.fromName || "GOLD FLOW").replace(/[<>"]/g, "")} <${from.address}>`,
    to: mail.to.join(", "),
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    ...(mail.replyTo ? { replyTo: mail.replyTo } : {}),
    ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo, references: [mail.inReplyTo] } : {}),
    ...(mail.ref ? { headers: { [REF_HEADER]: mail.ref } } : {}),
    ...(mail.attachments?.length ? { attachments: mail.attachments } : {}),
  });
};

/** Gmail שומר כל מה שנשלח דרך SMTP בתיקיית "נשלח": מחפשים שם את המענה לפי X-Nativ-Ref */
const gmailSentChecker: SentChecker = async (from, ref) => {
  const client = new ImapFlow({ host: "imap.gmail.com", port: 993, secure: true, auth: { user: from.address, pass: from.password }, logger: false, emitLogs: false, ...MAIL_TIMEOUTS });
  await client.connect();
  try {
    const sent = (await client.list()).find((m) => m.specialUse === "\\Sent")?.path ?? "[Gmail]/Sent Mail";
    const lock = await client.getMailboxLock(sent);
    try {
      const found = (await client.search({ header: { [REF_HEADER.toLowerCase()]: ref } }, { uid: true })) || [];
      return found.length > 0;
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => undefined);
  }
};

let sender: MailSender = gmailSender;
let sentChecker: SentChecker = gmailSentChecker;
/** לבדיקות: שליחה מדומה */
export function setMailSender(fn: MailSender | null) {
  sender = fn ?? gmailSender;
}
/** לבדיקות: בדיקת "נשלח" מדומה */
export function setSentChecker(fn: SentChecker | null) {
  sentChecker = fn ?? gmailSentChecker;
}

async function plantBox(plantId: string): Promise<Box> {
  const sql = await getSql();
  // למפעל ניסיון אין מייל (api/trial.ts) — גם אם איכשהו נרשמה לו תיבה
  const trial = await sql<{ n: number }>`select count(*)::int as n from trial_plants where plant_id = ${plantId}`;
  if (Number(trial[0]?.n) > 0) throw new Error("למפעל ניסיון אין מייל");
  const box = (await sql<{ address: string; secret_enc: string }>`
    select address, secret_enc from mailboxes where plant_id = ${plantId} and source = 'gmail' and status = 'connected' and secret_enc <> '' limit 1
  `)[0];
  if (!box) throw new Error("אין תיבת Gmail מחוברת לשליחה (ניהול ← תיבת הזמנות)");
  return { address: box.address, password: openSecret(box.secret_enc) };
}

/** יש למפעל תיבת Gmail מחוברת לשליחה (בלי לשלוח) — לפני עבודה שכל טעמה במייל */
export async function canSendPlantMail(plantId: string): Promise<boolean> {
  return plantBox(plantId).then(
    () => true,
    () => false,
  );
}

/** שולח מתיבת ה־Gmail המחוברת של המפעל. אין תיבה מחוברת — שגיאה. rejected: נמענים שהשרת סירב להם */
export async function sendPlantMail(plantId: string, mail: OutMail): Promise<{ rejected: string[] }> {
  if (!mail.to.length) throw new Error("אין נמענים");
  const box = await plantBox(plantId);
  // מדידת העלות לכל מפעל: מייל אחד שיצא מהתיבה של המפעל
  (await import("@/lib/metering.server")).meterAdd(plantId, "mails", 1);
  // בדיקות דפדפן: השרת רץ בתוך תהליך הבדיקה, במופע מודול אחר — מייל לא יוצא לרשת, נאסף כאן (globalThis משותף)
  const sink = (globalThis as { __nativMailSink__?: OutMail[] }).__nativMailSink__;
  if (Array.isArray(sink)) {
    sink.push(mail);
    return { rejected: [] };
  }
  const info = await sender(box, mail);
  return { rejected: (info?.rejected ?? []).map((who) => String((who as { address?: unknown })?.address ?? who).toLowerCase()) };
}

/** האם מענה עם המזהה הזה כבר יצא (ניסיון קודם שלא נרשם עד הסוף) */
export async function plantMailSent(plantId: string, ref: string): Promise<boolean> {
  return sentChecker(await plantBox(plantId), ref);
}

/**
 * למי עונים: במייל שהועבר מתיבה שלנו (office, gil...) — לשולח המקורי מתוך כותרות ההעברה; אחרת לשולח.
 */
export function replyRecipient(from: string, body: string, ownDomain = "plant.example"): string {
  const ours = (addr: string) => addr.toLowerCase().endsWith(`@${ownDomain}`);
  if (!ours(from)) return from;
  for (const line of body.split(/\r?\n/)) {
    const m = line.match(/^\s*(?:From|מאת)\s*:.*?([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/i);
    if (m && !ours(m[1]!)) return m[1]!.toLowerCase();
  }
  return from;
}
