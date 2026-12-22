/**
 * כללי קליטה לפי לקוח (בעלים 18.11.2026, פריט ef007e00 בתור).
 *
 * המקרה: user18@example.com העבירה מייל של user19@example.com (ספק לו), 25.10.2026 10:01, "FW: עיבודים",
 * "בבקשה לפתוח הזמנות חדשות" עם ארבע שורות (10,000 + 10,000 + 5,000 + 5,000 גליונות), בלי קבצים. נכנס לתור כ"הזמנה חדשה".
 * אצל הלקוח הזה מייל כזה הוא הודעה מוקדמת: ההזמנות נפתחות רק מהמייל שמגיע עם תעודות המשלוח של הלקוח.
 *
 * • CUSTOMER_RULES — הרשימה. לקוח נוסף = שורה אחת: דומיינים, שמות, ומה מייל הזמנה שלו חייב לשאת.
 * • customerRuleFor — הכלל של השולח (אחרי פתיחת ההעברה) או של הלקוח שזוהה.
 * • deliveryNoteEvidence — האם במייל יש תעודת משלוח של לקוח: "yes" / "maybe" (קובץ שלא נקרא — אולי סריקה של תעודה) / "no".
 * • customerHeadsUp — מייל של לקוח כזה שבוודאות אין בו תעודת משלוח: הודעה מוקדמת, לא הזמנה חדשה.
 *
 * מה לא ידוע: שמות הקבצים והמבנה של תעודות המשלוח של מ.מ. לא נראו. הזיהוי לפי מילים מקובלות בשם הקובץ ובטקסט ה־PDF;
 * תבנית חדשה — שורה ב־DELIVERY_NOTE_NAMES / DELIVERY_NOTE_TEXT. קובץ שלא נקרא (תמונה, PDF סרוק, Excel) נחשב "אולי תעודה",
 * והמייל ממשיך לניתוב הרגיל כמו קודם: טעות לכיוון "לא הזמנה" גרועה מפריט מיותר בתור.
 *
 * טהור: לא ניגש למסד. התור (פריטים שכבר ממתינים) ב־customer-rules.server.ts.
 */

export type CustomerRule = {
  id: string;
  /** שם הלקוח לסיבה במילים */
  label: string;
  /** שם קצר לסיבת הדחייה ("כפילות – הזמנות מ.מ. נפתחו") */
  short: string;
  /** דומיינים של השולח (גם תת־דומיין) */
  domains: string[];
  /** שם הלקוח ברשימת הלקוחות / בהזמנה */
  names: RegExp[];
  /** מה מייל הזמנה של הלקוח חייב לשאת. delivery_notes — תעודות המשלוח של הלקוח */
  orderMail: "delivery_notes";
};

export const CUSTOMER_RULES: CustomerRule[] = [
  {
    id: "mm2000",
    label: "ספק לו",
    short: "מ.מ.",
    domains: ["mm2000.biz"],
    names: [/(?<![א-ת])מ[.\s"״'׳]*מ[.\s"״'׳]*פתרונות\s+נייר/, /(?<![a-z0-9])m\.?\s*m\.?[\s-]*2000(?!\d)/i],
    orderMail: "delivery_notes",
  },
];

const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/;
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const OUR_DOMAIN = "plant.example";

const addressOf = (v: string) => (ADDRESS.exec(String(v ?? ""))?.[0] ?? "").toLowerCase();
const ours = (address: string) => address.endsWith(`@${OUR_DOMAIN}`);

/**
 * השולח האמיתי: במייל שהועבר מתיבה שלנו (office@, gil@) — הכתובת הראשונה שאינה שלנו בשורות "From:" / "מאת:" שבגוף;
 * אחרת השולח. אותו כלל כמו send.server replyRecipient, כאן טהור.
 */
export function mailSender(from: string, body: string): string {
  const direct = addressOf(from);
  if (!ours(direct)) return direct;
  for (const raw of String(body ?? "").split(/\r?\n/)) {
    const line = raw.replace(BIDI, "").replace(/^[>\s*]+/, "");
    if (!/^(?:from|מאת)\s*:/i.test(line)) continue;
    const found = addressOf(line);
    if (found && !ours(found)) return found;
  }
  return direct;
}

/** הכלל של הלקוח: לפי הדומיין של השולח, או לפי שם הלקוח שזוהה למייל. null — אין כלל */
export function customerRuleFor(who: { sender?: string; names?: (string | null | undefined)[] }): CustomerRule | null {
  const domain = addressOf(who.sender ?? "").split("@")[1] ?? "";
  const names = (who.names ?? []).map((n) => String(n ?? "").replace(BIDI, "")).filter(Boolean);
  for (const rule of CUSTOMER_RULES) {
    if (domain && rule.domains.some((d) => domain === d || domain.endsWith(`.${d}`))) return rule;
    if (names.some((n) => rule.names.some((re) => re.test(n)))) return rule;
  }
  return null;
}

/** שם קובץ של תעודת משלוח. תבנית חדשה — שורה כאן */
export const DELIVERY_NOTE_NAMES: RegExp[] = [
  /תעוד(?:ת|ות)[\s_.-]*משלוח/,
  // ת.משלוח / ת משלוח / ת_משלוח
  /(?<![א-ת])ת[.\s_-]+משלוח/,
  // ת"מ
  /(?<![א-ת])ת["״”'׳]מ(?![א-ת])/,
  /delivery[\s_.-]*note/i,
  // DN 12345 / DN_12345 / D.N-12345
  /(?<![a-z])d\.?n[\s_.#-]*\d/i,
  /packing[\s_.-]*list|(?<![a-z])pkl[\s_.-]*\d/i,
  /dispatch[\s_.-]*note|shipping[\s_.-]*(?:note|document)/i,
  /teud(?:a|at|ot)[\s_.-]*mishloa(?:ch|h)|(?<![a-z])mishloa(?:ch|h)/i,
];

/** כותרת של תעודת משלוח בטקסט ה־PDF (גם בסדר הפוך, כמו שיוצא מ־PDF בעברית). תבנית חדשה — כאן */
export const DELIVERY_NOTE_TEXT = /תעוד(?:ת|ות)\s*משלוח|משלוח\s*תעוד(?:ת|ות)|ת\.\s*משלוח|delivery\s*note|dispatch\s*note|packing\s*list/i;

const NOTE_FILE = /\.(pdf|jpe?g|png|tiff?|heic|webp|gif|bmp)$/i;
/** כותרת של הזמנה בטקסט: קובץ כזה אינו "בוודאות לא תעודה" — קורא הקובץ מחליט */
const ORDER_HEAD = /הזמנ(?:ה|ת)(?![א-ת])|purchase\s+order|(?<![a-z])order(?![a-z])/i;

/** שם של קובץ PDF / תמונה שאומר "תעודת משלוח" */
export function deliveryNoteFileName(name: string): boolean {
  const n = String(name ?? "").replace(BIDI, "").trim();
  return NOTE_FILE.test(n) && DELIVERY_NOTE_NAMES.some((re) => re.test(n));
}

/** טקסט של תעודת משלוח שאינה שלנו. תעודה של אות הזהב מזוהה ב־po-read ourDeliveryNote לפי plant.example שבמסמך */
export function customerDeliveryNoteText(text: string): boolean {
  const t = String(text ?? "").replace(BIDI, "").replace(/\s+/g, " ");
  if (/plant\.example/i.test(t)) return false;
  return DELIVERY_NOTE_TEXT.test(t.slice(0, 2500));
}

/**
 * יש במייל תעודת משלוח של לקוח?
 * yes — שם של קובץ או טקסט של PDF אומרים כך. no — אין קבצים, או שכל הקבצים הם PDF שנקראו ואינם תעודה ואינם הזמנה.
 * maybe — יש קובץ שלא נקרא (תמונה, PDF סרוק / בלי טקסט, סוג אחר): אולי תעודה סרוקה.
 * fileNames — בלי תמונות חתימה. texts — טקסט ה־PDF של הקבצים שנקראו (לא בהכרח באותו סדר).
 */
export function deliveryNoteEvidence(fileNames: string[], texts: string[]): "yes" | "maybe" | "no" {
  const names = fileNames.map((n) => String(n ?? "").trim()).filter(Boolean);
  const read = texts.map((t) => String(t ?? "")).filter((t) => t.replace(/\s+/g, "").length >= 40);
  if (names.some(deliveryNoteFileName) || read.some(customerDeliveryNoteText)) return "yes";
  if (!names.length) return "no";
  const pdfs = names.filter((n) => /\.pdf$/i.test(n));
  if (pdfs.length < names.length || read.length < pdfs.length) return "maybe";
  return read.some((t) => ORDER_HEAD.test(t.replace(/\s+/g, " ").slice(0, 1500))) ? "maybe" : "no";
}

export type HeadsUp = { rule: CustomerRule; reason: string };

/**
 * מייל של לקוח שההזמנות שלו נפתחות רק ממייל עם תעודות משלוח, ובוודאות אין בו תעודה: הודעה מוקדמת, לא הזמנה חדשה.
 * customer — שם הלקוח שזוהה למייל (רשימת הספקים והלקוחות), כשיש. עם תעודה, או עם קובץ שלא נקרא — null: הניתוב הרגיל ממשיך.
 */
export function customerHeadsUp(mail: { from: string; body: string; fileNames: string[]; texts: string[]; customer?: string }): HeadsUp | null {
  const rule = customerRuleFor({ sender: mailSender(mail.from, mail.body), names: [mail.customer] });
  if (!rule || rule.orderMail !== "delivery_notes") return null;
  if (deliveryNoteEvidence(mail.fileNames, mail.texts) !== "no") return null;
  return { rule, reason: `${rule.label}: מייל בלי תעודות משלוח הוא הודעה מוקדמת, לא הזמנה — ההזמנה נפתחת מהמייל שמגיע עם תעודות המשלוח של הלקוח` };
}

/** סיבת הדחייה של פריט שכבר בתור, כשההזמנות עוד לא נפתחו */
export function waitingReason(rule: CustomerRule): string {
  return `לא הזמנה – ממתין למייל עם תעודות משלוח (אצל ${rule.short} הזמנות נפתחות רק ממייל עם תעודות משלוח)`;
}

/** סיבת הדחייה של פריט שכבר בתור, כשההזמנות כבר נפתחו. "כפילות" — לא "זו לא הזמנה" (order-gate loadExamples) */
export function duplicateReason(rule: CustomerRule, opened: string): string {
  return `כפילות – הזמנות ${rule.short} נפתחו${opened ? ` (${opened})` : ""}; אצל ${rule.short} נפתחות רק ממייל עם תעודות משלוח`;
}

/** הכמויות שבהודעה המוקדמת: מהשורות שנקראו, ואם אין — מספרים ליד יחידה בגוף ("10,000 גליונות") */
export function headsUpQuantities(lines: { qty?: string | number | null }[], body: string): number[] {
  const out = new Set<number>();
  const add = (v: unknown) => {
    const n = Number(String(v ?? "").replace(/[,\s]/g, ""));
    if (Number.isFinite(n) && n >= 100) out.add(Math.round(n));
  };
  for (const l of lines) add(l.qty);
  if (!out.size) {
    for (const m of String(body ?? "").replace(BIDI, "").matchAll(/(\d{1,3}(?:,\d{3})+|\d{3,7})\s*(?:גי?ליונות|גיליון|יח(?:ידות|['׳])?|sheets?|units?|pcs)/gi)) add(m[1]);
  }
  return [...out];
}
