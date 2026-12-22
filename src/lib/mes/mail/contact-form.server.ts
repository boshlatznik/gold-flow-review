/**
 * POST /api/public/contact: טופס יצירת הקשר של האתר הציבורי. הפנייה נכנסת כמשימה לבעלים של מפעל הבית (createContactTask),
 * בלי מייל ובלי CONTACT_TO_EMAIL. הלוג הוא שורה בלי פרטים. הוולידציה, ההגבלה והתשובות: rules/mail-contact-form.ts.
 */
import { createHash } from "node:crypto";
import { createContactTask } from "@/lib/mes/mail/contact-task.server";
import { createLimiter, handleContact } from "@/lib/mes/rules/mail-contact-form";

/** יעד אחד קבוע: הפנייה נשמרת כמשימה, לא נשלחת לכתובת. ריק = 503 (לא קורה: הקבוע תמיד קיים) */
const TASK_TARGET = ["owner-task"];

const limiter = createLimiter();

function sourceKey(request: Request): string {
  const h = request.headers;
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "";
  if (!ip) return "";
  return createHash("sha256").update(`${process.env.BETTER_AUTH_SECRET?.trim() || "gold-flow-contact"}|${ip}`).digest("hex").slice(0, 24);
}

export async function handleContactRequest(request: Request): Promise<Response> {
  const r = await handleContact(request, {
    recipients: TASK_TARGET,
    limiter,
    now: Date.now,
    sourceKey: sourceKey(request),
    log: (line) => console.log(line),
    send: async (_to, mail) => createContactTask(mail.subject, mail.text),
  });
  return new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}
