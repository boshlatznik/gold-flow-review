/**
 * אותה הזמנה בלי אותו מספר (בעלים 18.11.2026, אחר הצהריים): פקעות שנפתחו ידנית מהמייל, ובשדה "הזמנת לקוח" נכתב טקסט חופשי
 * שמפנה למייל ("a worker mail 12.11" — פילטונה, פקעות 1003459–61, מבלט Dot151698). המייל עצמו נכנס אחר כך לתור כ"הזמנה חדשה",
 * כי הכפילות נבדקה רק לפי מספר ההזמנה.
 *
 * מה נחשב אותה הזמנה:
 * • אותו לקוח, וכל שורה שבמסמך נמצאת בפקע אחת: אותה כמות, ואותו מק״ט או אותו מבלט.
 * • בשדה "הזמנת לקוח" של הפקעות אין מספר הזמנה אחר: הזמנה חוזרת של אותו פריט באותה כמות, עם מספר הזמנה משלה, אינה כפילות.
 * • הפקעות נפתחו סביב המייל (לא לפני שהמייל נשלח, מלבד יום־יומיים של הפרשי שעון ותיבות).
 * ודאי (sure) — כשהטקסט החופשי מפנה למייל הזה: התאריך שבו הוא היום של המייל (±יום), או השם שבו הוא מי ששלח / העביר,
 * וכל הפקעות שנפתחו עם אותו טקסט נמצאות במסמך (פקעות נוספות = אולי מייל אחר מאותו יום).
 * בלי זה — "כבר נפתחה" שממתינה לאדם.
 *
 * וגם: מתי כפילות נסגרת לבד (sureDuplicate) — בעלים 18.11: "כפילות בביטחון גבוה מסומנת ככפילות, לא נשארת ממתינה"
 * (לקוח ו 4500048562 מול פקע 1003464).
 *
 * טהור: לא ניגש למסד. הטעינה: content-match.server.ts.
 */
import { diesInMail, dotKey, sameDie } from "@/lib/mes/rules/dies";
import type { KnownJob, OrderUpdate } from "@/lib/mes/mail/order-update";

const MAIL_WORD = /מייל|אימייל|דוא["״']?ל|(?<![a-z])e-?mail(?![a-z])|(?<![a-z])mail(?![a-z])/i;
const DATE = /(?<!\d)(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?!\d)/g;
const STOP = new Set(["mail", "email", "מייל", "אימייל", "הזמנה", "הזמנת", "order", "של", "לפי", "from", "מאת", "מיום", "מתאריך", "the", "per", "date", "טלפון", "phone"]);

export type MailRef = {
  /** הטקסט מפנה למייל ("mail" / "מייל") */
  mail: boolean;
  /** תאריכים שנכתבו בו: יום וחודש */
  days: { day: number; month: number }[];
  /** שמות שנכתבו בו (אותיות קטנות) */
  names: string[];
};

/** "a worker mail 12.11" → מפנה למייל, 12.11, tamir */
export function mailRef(orderNo: string | null | undefined): MailRef {
  const text = String(orderNo ?? "");
  const days: MailRef["days"] = [];
  for (const m of text.matchAll(DATE)) {
    const day = Number(m[1]);
    const month = Number(m[2]);
    if (day >= 1 && day <= 31 && month >= 1 && month <= 12) days.push({ day, month });
  }
  const names = [...new Set((text.replace(DATE, " ").toLowerCase().match(/[a-zא-ת]{3,}/g) ?? []).filter((w) => !STOP.has(w)))];
  return { mail: MAIL_WORD.test(text), days, names };
}

/**
 * יש בשדה "הזמנת לקוח" מספר הזמנה של ממש (לא תאריך, ולא טקסט חופשי): "4500048562", "PO262710", "5351".
 * "a worker mail 12.11", "טלפוני", ריק — לא.
 */
export function hasOrderNumber(orderNo: string | null | undefined): boolean {
  const text = String(orderNo ?? "").replace(DATE, " ");
  return /\d{3,}/.test(text);
}

export type RefMail = {
  /** מתי המייל התקבל, ומועדים של המייל המקורי כשהועבר */
  dates: (Date | null | undefined)[];
  /** מי שלח / העביר: שמות וכתובות */
  people: string[];
};

const ymd = (at: Date) => {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric" }).formatToParts(at);
  return { day: Number(parts.find((p) => p.type === "day")?.value ?? 0), month: Number(parts.find((p) => p.type === "month")?.value ?? 0) };
};

/** הטקסט החופשי מפנה למייל הזה: לפי התאריך (±יום) או לפי השם. "" — לא */
export function refMatches(ref: MailRef, mail: RefMail): "date" | "name" | "" {
  if (!ref.mail) return "";
  for (const at of mail.dates) {
    if (!at || Number.isNaN(at.getTime())) continue;
    for (const shift of [0, -1, 1]) {
      const d = ymd(new Date(at.getTime() + shift * 86_400_000));
      if (ref.days.some((r) => r.day === d.day && r.month === d.month)) return "date";
    }
  }
  const words = new Set(mail.people.flatMap((p) => String(p ?? "").toLowerCase().split("@")[0]!.match(/[a-zא-ת]{3,}/g) ?? []));
  return ref.names.some((n) => words.has(n)) ? "name" : "";
}

export type DocItem = { itemCode: string; qty: number; dies: string[] };
export type JobItem = { jobNo: string; itemCode: string; qty: number; dies: string[] };

const code = (v: string) => String(v ?? "").toUpperCase().replace(/[\s\-_.]/g, "");

/** מבלטים שנכתבו בשורה של מסמך (מק״ט, תיאור, פרטים) */
export function lineDies(...texts: (string | null | undefined)[]): string[] {
  return [...new Set(diesInMail(texts.filter(Boolean).join("\n"), false).map(dotKey).filter(Boolean))];
}

/**
 * כל שורה של המסמך מול פקע אחת (כל פקע פעם אחת): אותה כמות, ואותו מק״ט או אותו מבלט. mailDies — מבלטים שנכתבו במייל עצמו,
 * למסמך של שורה אחת. מחזיר את הפקעות שנמצאו לפי סדר השורות, ואיך כל אחת נמצאה; null — לא כל השורות נמצאו.
 */
export function sameContent(doc: DocItem[], jobs: JobItem[], mailDies: string[] = []): { jobNo: string; by: "item" | "die" }[] | null {
  const lines = doc.filter((l) => l.qty > 0);
  if (!lines.length) return null;
  const used = new Set<string>();
  const out: { jobNo: string; by: "item" | "die" }[] = [];
  for (const line of lines) {
    const dies = lines.length === 1 ? [...line.dies, ...mailDies] : line.dies;
    const free = jobs.filter((j) => !used.has(j.jobNo) && j.qty === line.qty);
    const byItem = code(line.itemCode) ? free.find((j) => code(j.itemCode) === code(line.itemCode)) : undefined;
    const byDie = byItem ? undefined : free.find((j) => j.dies.some((d) => dies.some((x) => sameDie(d, x))));
    const hit = byItem ?? byDie;
    if (!hit) return null;
    used.add(hit.jobNo);
    out.push({ jobNo: hit.jobNo, by: byItem ? "item" : "die" });
  }
  return out;
}

/** יש פריט משותף (מק״ט או מבלט), גם כשהכמות אחרת: לרמז בלבד */
export function sharesItem(doc: DocItem[], jobs: JobItem[]): boolean {
  return doc.some((l) => jobs.some((j) => (code(l.itemCode) && code(j.itemCode) === code(l.itemCode)) || j.dies.some((d) => l.dies.some((x) => sameDie(d, x)))));
}

/** הכרטיס של "כבר נפתחה" לפי התוכן */
export function contentUpdate(input: { orderNo: string; customer: string; jobs: KnownJob[]; byDie: boolean; ref: "date" | "name" | ""; dies: string[]; more?: number }): OrderUpdate {
  const nos = input.jobs.map((j) => j.jobNo).join(", ");
  const what = input.byDie ? "אותן כמויות ואותו מבלט" : "אותם פריטים ואותן כמויות";
  const die = input.dies.length ? ` · מבלט ${input.dies.slice(0, 3).join(", ")}` : "";
  const field = input.orderNo.trim() ? `בשדה הזמנת לקוח: "${input.orderNo.trim()}"` : "בלי מספר הזמנת לקוח";
  const why = input.ref === "date" ? " · התאריך שנכתב שם הוא התאריך של המייל" : input.ref === "name" ? " · השם שנכתב שם הוא השולח של המייל" : "";
  // באותו טקסט נפתחו עוד פקעות שאינן במסמך הזה: אולי מייל אחר מאותו יום — לא ודאי
  const more = input.more ? ` · עם אותו טקסט נפתחו עוד ${input.more} פקעות שאינן במסמך` : "";
  return {
    kind: "already_open",
    orderNo: input.orderNo,
    customer: input.customer,
    state: "open",
    jobs: input.jobs,
    diffs: [],
    markers: [],
    basis: "content",
    sure: Boolean(input.ref) && !input.more,
    summary: `כבר נפתחה: ${input.jobs.length === 1 ? "פקע" : "פקעות"} ${nos} · ${input.customer} — ${what}${die} · ${field}`.slice(0, 600),
    text: `${what}, אותו לקוח${die} · ${field}${why}${more}`.slice(0, 900),
  };
}

/**
 * כפילות בביטחון גבוה — נסגרת לבד, לא ממתינה לאדם:
 * • אותו מספר הזמנה אצל אותו לקוח (הלקוח נקרא מהמסמך), באותן שורות, ויש לה פקעות שעוד לא הסתיימו.
 * • אותה הזמנה לפי התוכן, כשהטקסט שבשדה "הזמנת לקוח" מפנה למייל הזה (sure).
 * לא נסגר לבד: עדכון (יש הבדל), סימן בנושא (עדכון / ביטול / חוזר), הזמנה שכל הפקעות שלה הסתיימו (אולי הזמנה חוזרת),
 * התאמה לפי מבלט בלבד (הכמות לא הושוותה), ולקוח שלא נקרא מהמסמך.
 */
export function sureDuplicate(update: OrderUpdate | null | undefined, order: { customer?: string; lines?: unknown[] } | null | undefined): boolean {
  if (!update || update.kind !== "already_open" || update.state !== "open") return false;
  if (!update.jobs.length || update.markers.length || update.diffs.length) return false;
  if (!String(order?.customer ?? "").trim() || !order?.lines?.length) return false;
  if (update.basis === "content") return update.sure === true;
  return update.basis === "order" || update.basis === "document";
}

/** הסיבה של הסגירה האוטומטית. מתחילה ב"כפילות": לא מלמדת את המסנן "לא הזמנה" */
export function duplicateReason(update: OrderUpdate): string {
  const jobs = `${update.jobs.length === 1 ? "פקע" : "פקעות"} ${update.jobs.map((j) => j.jobNo).slice(0, 8).join(", ")}`;
  const no = update.orderNo.trim();
  const what = update.basis === "content" ? `אותה הזמנה כבר נפתחה (${no ? `"${no}"` : "בלי מספר הזמנת לקוח"}; אותם פריטים וכמויות)` : `הזמנה ${no} כבר נפתחה, באותן שורות`;
  return `כפילות – ${what}: ${jobs}${update.customer ? ` · ${update.customer}` : ""}`.slice(0, 300);
}
