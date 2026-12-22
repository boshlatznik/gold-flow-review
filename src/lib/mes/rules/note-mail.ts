import { NO_BRAND, type MailBrand } from "@/lib/mes/rules/plant-profile";
/**
 * שליחת תעודת משלוח במייל (בעלים 4.11: "כפתור שליחה ישירה למייל שמוגדר כמייל קבלת תעודות משלוח (ניתן גם לכמה מיילים יחד)").
 * הכתובות נשמרות בכרטיס הלקוח (customers.docs_emails), מופרדות בפסיקים.
 *
 * • parseMails: כתובות מטקסט חופשי, גם מודבק מ־Outlook. מה שאינו כתובת תקינה חוזר ב־bad, ולא נזרק בשקט.
 * • mailsProblem / mailsText: בדיקה לפני שמירה, והצורה שנשמרת.
 * • noteMailBlock: מה עוצר שליחה לפי מצב התעודה.
 * • noteMailContent / ourNoteFile: הנושא, הגוף ושם הקובץ. הנושא בצורה ששער ההזמנות מזהה כמסמך שלנו (mail/route.server), אז תשובה של לקוח לא נקלטת כהזמנה.
 *
 * לא עושה: לא שולח ולא כותב למסד (api/delivery-mail).
 */
export const MAX_NOTE_MAILS = 10;

/** אותיות לטיניות בלבד: כתובת שהוקלדה במקלדת עברית נתפסת כאן, ולא בהחזרה מהשרת של הלקוח */
const ADDRESS = /^[a-z0-9][a-z0-9._%+'-]*@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/;
const isAddress = (token: string) => ADDRESS.test(token) && !token.includes("..") && !token.includes(".@");

export function parseMails(text: string): { mails: string[]; bad: string[] } {
  const tokens = String(text ?? "")
    // סימני כיוון שנדבקים לטקסט לטיני בהעתקה מעברית: בלי זה הכתובת נראית תקינה ונדחית
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, "")
    // "Cohen, Raz" <raz@x.co>: הפסיק בתוך השם לא מפריד בין כתובות
    .replace(/"[^"]*"(?=\s*<)/g, " ")
    .replace(/mailto:/gi, " ")
    // Raz Cohen <raz@x.co>: השם יורד, אבל כתובת שנכתבה לפניו בלי פסיק נשארת
    .replace(/([^,;<>]*)<([^<>]*)>/g, (_, name: string, address: string) => ` ${(name.match(/\S+@\S+/g) ?? []).join(" ")} ${address} `)
    .split(/[\s,;]+/)
    .map((token) => token.toLowerCase())
    .filter(Boolean);
  const unique = [...new Set(tokens)];
  return { mails: unique.filter(isAddress), bad: unique.filter((token) => !isAddress(token)) };
}

/** הצורה שנשמרת בכרטיס */
export function mailsText(text: string): string {
  return parseMails(text).mails.join(", ");
}

/** מה שגוי ברשימה לפני שמירה. ריק = אפשר לשמור */
export function mailsProblem(text: string): string {
  const { mails, bad } = parseMails(text);
  if (bad.length) return `כתובת לא תקינה: ${bad[0]}`;
  if (mails.length > MAX_NOTE_MAILS) return `עד ${MAX_NOTE_MAILS} כתובות ללקוח`;
  return "";
}

/** אותן כתובות, בלי קשר לסדר */
export function sameMails(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((mail) => b.includes(mail));
}

/**
 * למה אי אפשר לשלוח תעודה במצב הזה. ריק = אפשר. kind = charge: חיוב חומר עזר בלי תעודה, מסמך לחשבשבת בלבד.
 * מסמך H<פקע>: רישום של מה שיצא בחשבשבת, לא תעודה. המספר לא מוכר ללקוח, והכמות יכולה לחבר כמה תעודות אמיתיות.
 */
export function noteMailBlock(status: string, kind = "note", docNo = ""): string {
  if (kind === "charge") return "חיוב חומר עזר הוא מסמך לחשבשבת בלבד, ולכן לא נשלח";
  if (docNo.startsWith("H")) return "זה רישום של תעודה שיצאה בחשבשבת, ולא תעודה שנשלחת ללקוח";
  if (status === "draft") return "טיוטה עוד לא נשלחת. קודם מנפיקים אותה";
  if (status === "cancelled") return "התעודה בוטלה, ולכן לא נשלחת";
  return "";
}

/** הקובץ שאנחנו מצרפים: ציור של העמוד, בלי טקסט, אז רק השם שלו מזהה אותו כשהוא חוזר בתשובה */
export function ourNoteFile(name: string): boolean {
  return /^(?:תעודת משלוח|Packing List) [MP]\d+-\d{2}\.pdf$/.test(String(name ?? "").trim());
}

/**
 * כמה תעודות במייל אחד (בעלים 12.11.2026: "בסימון מספר תעודות משלוח, להוסיף כפתור שליחה במייל... לינק לחתימה במייל ללקוח עם התעודות").
 * תעודה אחת: אותו נושא ואותו גוף כמו noteMailContent. url: קישור החתימה לתעודות שעוד לא נחתמו ("" = בלי קישור).
 * הנושא בצורה ששער ההזמנות מזהה כמסמך שלנו (ourOutgoingSubject), כמו בתעודה אחת.
 */
export function notesMailContent(labels: string[], customer: string, signer: string, lang: "he" | "en", url: string, brand: MailBrand = NO_BRAND): { subject: string; text: string } {
  const one = labels.length === 1;
  const base = noteMailContent(labels[0] ?? "", customer, signer, lang, brand);
  const list = labels.join(", ");
  if (lang === "en") {
    const subject = one ? base.subject : `Packing Lists ${list}${fromEn(brand)} · ${customer}`;
    const head = one ? `Please find attached Packing List ${list} – ${customer}.` : `Please find attached ${labels.length} Packing Lists – ${customer}: ${list}.`;
    const sign = url ? ["", one ? "To confirm receipt of the goods, please sign here:" : "To confirm receipt of the goods, please sign here (one signature for all of them, or one by one):", url, "The link is valid for 72 hours."] : [];
    return { subject, text: [head, ...sign, "", "Best regards,", signer, ...nameLine(brand.nameEn)].join("\n") };
  }
  const subject = one ? base.subject : `תעודות משלוח ${list}${fromHe(brand)} · ${customer}`;
  const head = one ? `מצורפת תעודת משלוח ${list} – ${customer}.` : `מצורפות ${labels.length} תעודות משלוח – ${customer}: ${list}.`;
  const sign = url ? ["", one ? "לאישור קבלת הסחורה, נא לחתום בקישור:" : "לאישור קבלת הסחורה, נא לחתום בקישור (חתימה אחת על כולן, או על כל תעודה בנפרד):", url, "הקישור תקף 72 שעות."] : [];
  return { subject, text: [head, ...sign, "", "בברכה,", signer, ...nameLine(brand.nameHe)].join("\n") };
}

/** מייל אוטומטי בהנפקה (בעלים 16.11): בלי קובץ מצורף — הקישור מציג את התעודה ומאפשר לחתום */
export function autoNoteMailContent(label: string, customer: string, lang: "he" | "en", url: string, brand: MailBrand = NO_BRAND): { subject: string; text: string } {
  if (lang === "en")
    return {
      subject: `Packing List ${label}${fromEn(brand)} · ${customer}`,
      text: [`Packing List ${label} – ${customer} was issued today.`, "", "To view it and confirm receipt of the goods, please sign here:", url, "The link is valid for 72 hours.", "", "Best regards,", ...nameLine(brand.nameEn)].join("\n"),
    };
  return {
    subject: `תעודת משלוח ${label}${fromHe(brand)} · ${customer}`,
    text: [`הונפקה תעודת משלוח ${label} – ${customer}.`, "", "לצפייה בתעודה ולאישור קבלת הסחורה, נא לחתום בקישור:", url, "הקישור תקף 72 שעות.", "", "בברכה,", ...nameLine(brand.nameHe)].join("\n"),
  };
}

/** "מאות הזהב" / " from Gold Letter" after the note number: the plant's short name (plant_profile); none — nothing */
const fromHe = (b: MailBrand) => (b.shortHe ? ` מ${b.shortHe}` : "");
const fromEn = (b: MailBrand) => (b.shortEn ? ` from ${b.shortEn}` : "");
const nameLine = (name: string) => (name ? [name] : []);

/** מה הלקוח מקבל. signer: מי ששלח, כמו בהזמנה לאישור */
export function noteMailContent(label: string, customer: string, signer: string, lang: "he" | "en", brand: MailBrand = NO_BRAND): { subject: string; text: string; filename: string } {
  const file = label.replace(/\//g, "-");
  if (lang === "en")
    return {
      subject: `Packing List ${label}${fromEn(brand)} · ${customer}`,
      text: [`Please find attached Packing List ${label} – ${customer}.`, "", "Best regards,", signer, ...nameLine(brand.nameEn)].join("\n"),
      filename: `Packing List ${file}.pdf`,
    };
  return {
    subject: `תעודת משלוח ${label}${fromHe(brand)} · ${customer}`,
    text: [`מצורפת תעודת משלוח ${label} – ${customer}.`, "", "בברכה,", signer, ...nameLine(brand.nameHe)].join("\n"),
    filename: `תעודת משלוח ${file}.pdf`,
  };
}

/**
 * What the auto mail on issue did (audit 10.12 #11), for the issuer's warning: sent, off (the card doesn't ask for it, or it went
 * already), failed (the send failed; the history says why), no-address (the card asks for it but holds no valid address).
 */
export type AutoMailOutcome = "sent" | "off" | "failed" | "no-address";
/** the history row of an auto mail while it is going out; it becomes 'mail' once the server took it, or 'note' with the reason */
export const AUTO_MAIL_SENDING = "mail-sending";
/** a row still "going out" after this long never finished (the request died): it counts as failed */
export const AUTO_MAIL_STALE_MINUTES = 10;
