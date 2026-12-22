/**
 * כללים קשיחים לפני ה־AI בשער ההזמנות (תוכנית קליטת ההזמנות P1-3, 18.11.2026).
 * כל כלל הוא טעות אמיתית מתור האישורים: מייל שאינו הזמנה חדשה של לקוח ונכנס לתור כ"הזמנה חדשה".
 *
 * • recall — "Recall:" / ביטול שליחה של Outlook.
 * • our_purchase_order — הזמנת רכש שאות הזהב שלחה לספק ("הזמנת רכש 14352 מאות הזהב", הזמנת רכש 26/R00001 מ־GOLD FLOW).
 * • our_document — "הזמנה 22425 מאות הזהב": מסמך הזמנה שיצא מחשבשבת שלנו, בלי המילה "רכש".
 * • supplier_document — אישור הזמנה / Sales Order / Proforma של מי שמוכר לנו (לא משולח שהוא לקוח בלבד).
 * • open_orders_report — דוח / בירור הזמנות פתוחות, אספקות פתוחות.
 * • status_mail — "מוכן למשלוח". • graphics — GRAPHIC APPROVAL / אישור גרפיקה, וגם תגובה בשרשור שהגוף שלה אישור ("מאושרת להדפסה").
 *   וגם מייל שכל קובצי ה־PDF שלו הם קדם דפוס / הגהה לאישור, בלי שום דבר שנראה כמו הזמנה (prepress-files.ts).
 * • packing_invoice — Packing List (PKL_) / חשבונית. • quote — הצעת מחיר / בקשה להצעה.
 * • our_quote / our_mail — מייל יוצא: איש צוות שלנו כתב או ענה (outgoing.ts). עם לשון של הצעת מחיר — הצעה שיצאה מאיתנו.
 * • quote_request — לקוח מבקש הצעת מחיר ("אבקש הצעת מחיר").
 * • thread_reply — RE: / FW: על מספר הזמנה שכבר יש לו פקע, בלי קובץ (threadOnExistingOrder; החיפוש במסד ב־pre-rules.server.ts).
 * • customer_heads_up — כלל לפי לקוח (customer-rules.ts): אצל ספק לו הזמנה נפתחת רק מהמייל עם תעודות המשלוח שלו;
 *   מייל שלו שבוודאות אין בו תעודה הוא הודעה מוקדמת.
 *
 * הכללים ה"רכים" (דוח, סטטוס, גרפיקה, חשבונית, הצעה, אישור) לא חלים כשמצורף קובץ שנראה כמו הזמנת רכש של לקוח
 * (טקסט הקובץ או שמו) — אז המייל ממשיך לניתוב הרגיל. טעות לכיוון "לא הזמנה" גרועה מפריט מיותר בתור.
 *
 * לא עושה: לא ניגש למסד, לא קורא קבצים ולא שואל AI. הזמנת ייצור מ־NextERP של לקוח ד ("הזמנת יצור מספק … : אות הזהב")
 * היא הזמנה של לקוח (route.server.ts customerErpOrder) ואין כאן כלל שסוגר אותה.
 */
import { approvalLanguage, replyOwnText } from "./approval-reply";
import { authoredByUs, orderApproval, quotedThread, quoteLanguage, quoteRequest } from "./outgoing";
import { orderNumbers } from "./classify";
import { prepressOnly } from "./prepress-files";
import { normOrderNo } from "./duplicates";
import { customerHeadsUp } from "./customer-rules";

export type PreRuleKind =
  | "recall"
  | "our_purchase_order"
  | "our_document"
  | "supplier_document"
  | "open_orders_report"
  | "status_mail"
  | "graphics"
  | "packing_invoice"
  | "quote"
  | "our_quote"
  | "quote_request"
  | "our_mail"
  | "thread_reply"
  | "customer_heads_up"
  /** כלל סינון שבמסד (mail-rules.ts): מנהל הוסיף אותו, או שהוא מהכללים ההתחלתיים */
  | "data_rule";

/** docType — כמו בשער (order-gate GateVerdict.docType). ruleId / category — רק לכלל שבמסד (data_rule) */
export type PreRule = {
  kind: PreRuleKind;
  reason: string;
  docType: "our_purchase_order" | "supplier_document" | "other_topic" | "not_order";
  ruleId?: string;
  category?: string;
};

export type PreRuleInput = {
  subject: string;
  body?: string;
  /** שמות הקבצים המצורפים (בלי תמונות חתימה) */
  fileNames?: string[];
  /** טקסט ה־PDF של הקבצים, כשנקרא */
  texts?: string[];
  /** כתובת השולח (From) כמו שהגיעה: איש צוות שלנו שכותב או עונה — מייל יוצא (outgoing.ts) */
  from?: string;
  /** מי השולח ברשימת הספקים והלקוחות. "" — לא ברשימה */
  role?: "customer" | "supplier" | "both" | "";
  /** שם הלקוח שזוהה למייל (רשימת הספקים והלקוחות), לכללים לפי לקוח (customer-rules.ts) */
  customer?: string;
};

const REPLY_PREFIX = /^\s*((fwd?|fw|re|הועבר|השב|תשובה)\s*:\s*)+/i;
/** "מאות הזהב" — מי שהנפיק (גם "מ-אות הזהב", רווחים כפולים) */
const FROM_US = /(?:^|[\s,;:·|-])מ[-־–]?\s*אות\s+הזהב/;
/** מילת הזמנה בנושא: מייל כזה לא נסגר על "חשבונית" / "הצעת מחיר" שמוזכרות לידה */
const ORDER_WORD = /הזמנ(?:ה|ת)(?![א-ת])|purchase\s+order|\bP\.?\s?O\.?(?:\s*[#:-]|\s*\d|\b)/i;

/** הנושא אומר "הזמנה" / Purchase Order: כלל רך (חשבונית, הצעה, כלל סינון שבמסד) לא סוגר מייל כזה */
export function orderWordInSubject(subject: string): boolean {
  return ORDER_WORD.test(bareSubject(subject));
}

/** נושא בלי RE / FW ורווחים כפולים */
export function bareSubject(subject: string): string {
  return String(subject ?? "").replace(REPLY_PREFIX, "").replace(/\s+/g, " ").trim();
}

/** קובץ שהטקסט שלו נפתח כמו הזמנת רכש של לקוח (הכותרת בתחילת המסמך) */
export function customerPoText(texts: string[]): boolean {
  return texts.some((t) => /הזמנת\s+(?:רכש|טובין|יי?צור)|purchase\s+order|\bP\.?O\.?\s*(?:#|No\b)/i.test(String(t ?? "").replace(/\s+/g, " ").slice(0, 1500)));
}

/** שם קובץ של הזמנה (PO_153545.pdf, Tovin_5327_x.pdf, הזמנת רכש 660391.pdf) — לא אישור הזמנה */
export function orderFileName(name: string): boolean {
  const n = String(name ?? "");
  if (/confirm|אישור|acknowledg/i.test(n)) return false;
  return /(?:^|[^a-z])p\.?o[\W_]?\d|purchase[ _-]?order|tovin|הזמנ/i.test(n);
}

const RECALL_SUBJECT = /^\s*(?:recall|אחזור|ביטול\s+שליחה|ביטול\s+הודעה)\s*:/i;
const RECALL_BODY = /would like to recall the message|מעוניי?ן\s+לאחזר\s+את\s+ההודעה|מבקש(?:ת)?\s+לבטל\s+את\s+(?:שליחת\s+)?ההודעה/i;

const OPEN_ORDERS = /הזמנות\s+פתוחות|אספקות\s+פתוחות|יתר(?:ה|ות)\s+(?:הזמנות\s+)?פתוח(?:ה|ות)|open\s+orders\b|open\s+order\s+(?:inquiry|report|status|list)|open\s+deliveries\b/i;
const READY_TO_SHIP = /מוכ(?:ן|נה|נים|נות)\s+ל(?:משלוח|איסוף)|ready\s+(?:for|to)\s+(?:shipment|shipping|ship|dispatch|pick[\s-]?up|collection)/i;
const GRAPHICS = /graphics?\s+approval|artwork\s+approval|proof\s+approval|אישור\s+(?:גרפיקה|גרפי|סקיצה|הגהה)/i;
const PACKING_SUBJECT = /\bPKL[_ -]?\d+|packing\s+list|\binvoices?\b|חשבונית/i;
const PACKING_FILE = /^(?:PKL[_ -]?\d|(?:tax[ _-]?)?invoice[ _-]?\d|inv[_-]\d|חשבונית)/i;
const QUOTE = /הצע(?:ת|ות)\s+מחיר|בקש(?:ה|ת)\s+(?:ל)?הצע(?:ה|ת)|\bquotation\b|\bquote\b|\bRFQ\b/i;
/** כותרת של מסמך מכירה עם מספר: "Order Confirmation No. 4411", "Sales Order SO-7781", "אישור הזמנה מס' 3321" */
const SELLER_DOC = /(?:order\s+confirmation|sales\s+order|sales\s+confirmation|order\s+acknowledge?ment|אישור\s+הזמנה)\s*(?:no\.?|number|#|מס(?:פר|['׳.])?)?\s*[:#-]?\s*[A-Z]{0,4}[-/]?\d{3,}|pro-?forma\s+invoice/i;
const SELLER_FILE = /order[ _-]?confirm|orderconfirmation|sales[ _-]?order|order[ _-]?ack|pro-?forma|אישור[ _-]?הזמנה/i;

/**
 * הכלל שחל על המייל, או null. הסדר: ביטול שליחה, מסמכים שלנו (הנושא אומר מי הנפיק), ואז הכללים הרכים.
 */
export function preRule(input: PreRuleInput): PreRule | null {
  const raw = String(input.subject ?? "");
  const s = bareSubject(raw);
  const body = String(input.body ?? "");
  const files = (input.fileNames ?? []).map((n) => n.trim()).filter(Boolean);

  if (RECALL_SUBJECT.test(raw) || RECALL_SUBJECT.test(s) || RECALL_BODY.test(body.slice(0, 400))) {
    return { kind: "recall", docType: "not_order", reason: "ביטול שליחה של הודעה (Recall) — לא הזמנה" };
  }

  // הזמנת רכש של אות הזהב לספק: מ־GOLD FLOW (26/R00001), או מחשבשבת ("… מאות הזהב")
  const ours = /הזמנת\s+רכש\s+(26\/R\d{5})/.exec(s);
  if (ours) return { kind: "our_purchase_order", docType: "our_purchase_order", reason: `זו הזמנת רכש של אות הזהב לספק (${ours[1]}), לא הזמנה של לקוח` };
  const po = /הזמנת\s+רכש\s*(?:מס(?:פר|['׳.])?\s*)?[:#-]?\s*([\w/-]*\d[\w/-]*)/.exec(s);
  if (po && FROM_US.test(s.slice(po.index + po[0].length))) {
    return { kind: "our_purchase_order", docType: "our_purchase_order", reason: `זו הזמנת רכש של אות הזהב לספק (${po[1]}), לא הזמנה של לקוח` };
  }
  // "הזמנה 22425 מאות הזהב תעשיות…" — מסמך הזמנה שיצא מחשבשבת שלנו (בלי "רכש")
  const doc = /(?:^|[\s:·|-])הזמנה\s*(?:מס(?:פר|['׳.])?\s*)?(\d{4,6})(?=\s)/.exec(s);
  const customerFile = customerPoText(input.texts ?? []) || files.some(orderFileName);
  if (doc && !customerFile && FROM_US.test(s.slice(doc.index + doc[0].length))) {
    return { kind: "our_document", docType: "not_order", reason: `זה מסמך שאות הזהב שלחה (הזמנה ${doc[1]} מחשבשבת), לא הזמנה של לקוח` };
  }

  // מכאן כללים רכים: קובץ שנראה כמו הזמנת רכש של לקוח — המייל ממשיך לניתוב הרגיל
  if (customerFile) return null;

  // מייל יוצא: איש צוות שלנו כתב או ענה (לא העברה של מייל של לקוח). לעולם לא הזמנה של לקוח בעצמו. הכללים המדויקים שלמטה
  // (דוח, סטטוס, חשבונית…) קודמים; בלי אף אחד מהם — בסוף: הצעת מחיר שיצאה מאיתנו, או סתם מייל יוצא
  const own = replyOwnText(body);
  const outgoing = Boolean(input.from) && authoredByUs({ from: input.from!, subject: raw, body });
  if (outgoing && quoteLanguage(own)) return { kind: "our_quote", docType: "other_topic", reason: "הצעת מחיר שאות הזהב שלחה ללקוח, שטרם אושרה — לא הזמנה" };
  // לקוח מבקש הצעת מחיר ("אבקש הצעת מחיר"): לא הזמנה. אישור מפורש של הצעה ("מאשרים את ההצעה, נא לייצר") אינו בקשה
  if (!outgoing && quoteRequest(own) && !orderApproval(own)) return { kind: "quote_request", docType: "other_topic", reason: "בקשה להצעת מחיר מלקוח — לא הזמנה" };

  if (OPEN_ORDERS.test(s)) return { kind: "open_orders_report", docType: "other_topic", reason: "דוח / בירור הזמנות פתוחות — לא הזמנה חדשה" };
  if (READY_TO_SHIP.test(s)) return { kind: "status_mail", docType: "other_topic", reason: "הודעת סטטוס (מוכן למשלוח) — לא הזמנה חדשה" };
  if (GRAPHICS.test(s)) return { kind: "graphics", docType: "other_topic", reason: "אישור גרפיקה — לא הזמנה חדשה" };
  // תגובה בשרשור שהגוף שלה (בלי הציטוט) הוא אישור — "מאושרת להדפסה", approved — בלי קובץ הזמנה: אישור גרפיקה, לא הזמנה חדשה (3c6a8295)
  // "מאושר" לבדו בתגובה להצעת מחיר שלנו הוא אישור של ההצעה — זה מה שהופך אותה להזמנה, לא אישור גרפיקה: ממשיך לניתוב
  const approval = REPLY_PREFIX.test(raw) && !outgoing ? approvalLanguage(own) : "";
  if (approval === "print" || (approval === "bare" && !quoteLanguage(quotedThread(body)))) {
    return { kind: "graphics", docType: "other_topic", reason: "אישור גרפיקה להדפסה בתגובה בשרשור — לא הזמנה חדשה" };
  }

  const docs = files.filter((n) => /\.(pdf|xlsx?|docx?)$/i.test(n));
  // כל קובצי ה־PDF הם קדם דפוס / הגהה לאישור (שם הקובץ או הטקסט שבו), ואין במייל שום דבר שנראה כמו הזמנה (prepress-files.ts)
  const prepress = prepressOnly({ subject: raw, body, fileNames: files, texts: input.texts ?? [] });
  if (prepress) return { kind: "graphics", docType: "other_topic", reason: prepress };
  const packingFiles = docs.length > 0 && docs.every((n) => PACKING_FILE.test(n));
  if ((PACKING_SUBJECT.test(s) && !ORDER_WORD.test(s)) || packingFiles) {
    return { kind: "packing_invoice", docType: "not_order", reason: "Packing List / חשבונית — לא הזמנה של לקוח" };
  }
  if (QUOTE.test(s) && !ORDER_WORD.test(s)) {
    return outgoing
      ? { kind: "our_quote", docType: "other_topic", reason: "הצעת מחיר שאות הזהב שלחה ללקוח, שטרם אושרה — לא הזמנה" }
      : { kind: "quote", docType: "other_topic", reason: "הצעת מחיר / בקשה להצעה — לא הזמנה" };
  }

  // מסמך של מי שמוכר לנו. לקוח בלבד שכותב "אישור הזמנה" — נשאר לשאלה הרגילה
  if (input.role !== "customer" && (SELLER_DOC.test(s) || files.some((n) => SELLER_FILE.test(n)))) {
    return { kind: "supplier_document", docType: "supplier_document", reason: "אישור הזמנה של ספק לאות הזהב (מסמך מכירה) — לא הזמנה של לקוח" };
  }
  // כלל לפי לקוח (customer-rules.ts), אחרי כל הכללים המדויקים: לקוח שההזמנות שלו נפתחות רק ממייל עם תעודות המשלוח שלו, ובמייל
  // בוודאות אין תעודה — הודעה מוקדמת. תגובה של איש צוות שלנו (שמצטטת את הלקוח) אינה מייל של הלקוח
  const headsUp = outgoing ? null : customerHeadsUp({ from: input.from ?? "", body, fileNames: files, texts: input.texts ?? [], customer: input.customer });
  if (headsUp) return { kind: "customer_heads_up", docType: "other_topic", reason: headsUp.reason };
  // מייל יוצא בלי מסמך מצורף: לא הזמנה של לקוח בעצמו. עם מסמך (אולי הזמנה של לקוח שאיש צוות צירף לתגובה) — ממשיך לניתוב הרגיל,
  // ושם קורא הקובץ מחליט
  if (outgoing && docs.length === 0) return { kind: "our_mail", docType: "other_topic", reason: "מייל יוצא של אות הזהב (נכתב אצלנו) — לא הזמנה של לקוח" };
  return null;
}

/** מספרי הזמנה שבנושא: PO-, "הזמנה N", "הזמנת טובין:N", ומספר NextERP ("No 73/051103") */
export function subjectOrderNos(subject: string): string[] {
  const s = bareSubject(subject);
  const erp = [...s.matchAll(/(?<![\d/])(\d{2}\/\d{5,6})(?![\d/])/g)].map((m) => m[1]!);
  return [...new Set([...orderNumbers(s), ...erp])].filter((n) => n.replace(/\D/g, "").length >= 4);
}

/** מפתחות להשוואה מול orders.order_no (כמו duplicates.normOrderNo), עם ובלי קידומת PO / SO */
export function orderNoKeys(orderNos: string[]): string[] {
  const out = new Set<string>();
  for (const n of orderNos) {
    const k = normOrderNo(n);
    if (!k) continue;
    out.add(k);
    const bare = k.replace(/^(?:po|so)(?=\d)/, "");
    if (bare.replace(/\D/g, "").length >= 4) {
      out.add(bare);
      out.add(`po${bare}`);
    }
  }
  return [...out];
}

export type ExistingOrder = { orderNo: string; jobNo: string; customer: string };

const nameKey = (v: string) => String(v ?? "").toLowerCase().replace(/["״'׳.,\s-]+/g, " ").trim();
const sameName = (a: string, b: string) => {
  const x = nameKey(a);
  const y = nameKey(b);
  return Boolean(x) && Boolean(y) && (x === y || x.includes(y) || y.includes(x));
};

/**
 * תגובה / העברה (RE: / FW:) על מספר הזמנה שכבר יש לו פקע, בלי שום קובץ מצורף — לא הזמנה חדשה.
 * hits — ההזמנות הקיימות עם המספרים שבנושא. customer — הלקוח של השולח, כשהוא מוכר: רק הזמנות שלו נחשבות;
 * בלי לקוח מוכר (העברה מתיבה שלנו בלי כותרות) — רק כשהמספר שייך ללקוח אחד, כדי שמספר קצר של לקוח אחר לא יסגור הזמנה אמיתית.
 * מייל עם קובץ הזמנה על מספר קיים — אולי עדכון / תיקון, ולא נסגר כאן (P1-8).
 */
export function threadOnExistingOrder(subject: string, attached: number, hits: ExistingOrder[], customer = ""): PreRule | null {
  if (!REPLY_PREFIX.test(String(subject ?? "")) || attached > 0 || !hits.length) return null;
  const own = customer ? hits.filter((h) => sameName(h.customer, customer)) : hits;
  if (!own.length) return null;
  const customers = [...new Set(own.map((h) => nameKey(h.customer)))];
  if (!customer && customers.length > 1) return null;
  const orderNo = own[0]!.orderNo;
  const jobs = [...new Set(own.filter((h) => h.orderNo === orderNo).map((h) => h.jobNo).filter(Boolean))].slice(0, 6);
  return {
    kind: "thread_reply",
    docType: "other_topic",
    reason: `תגובה בשרשור של הזמנה ${orderNo} שכבר נפתחה${jobs.length ? ` (פקע ${jobs.join(", ")})` : ""}${own[0]!.customer ? ` · ${own[0]!.customer}` : ""} — לא הזמנה חדשה`,
  };
}

/**
 * מה שקורא הקובץ אמר על מסמך שאינו הזמנה של לקוח (po-read notCustomerOrder / docTypeReason) — סוג המסמך, או null.
 * "זה לא מסמך הזמנה" (שרטוט, מכתב) לא נאכף: ההזמנה יכולה להיות בגוף המייל.
 */
export function docTypeOfReadError(message: string): PreRule | null {
  const m = String(message ?? "");
  if (/הזמנת רכש של אות הזהב לספק/.test(m)) return { kind: "our_purchase_order", docType: "our_purchase_order", reason: m };
  if (/מסמך של ספק לאות הזהב|אישור הזמנה של ספק לאות הזהב/.test(m)) return { kind: "supplier_document", docType: "supplier_document", reason: m };
  if (/תעודת משלוח של אות הזהב/.test(m)) return { kind: "our_document", docType: "not_order", reason: m };
  return null;
}

/**
 * טיוטות מהמייל אחרי קריאת הקבצים: כשכל הקבצים שנקראו הם מסמך שאינו הזמנה של לקוח — הכלל (המייל לא נכנס לתור).
 * חלק מהקבצים כאלה וחלק הזמנות — drop: אלה שלא נכנסים לתור.
 */
export function draftsDocType<T extends { file: string; error: string }>(drafts: T[]): { rule: PreRule | null; drop: Set<T> } {
  const drop = new Set<T>();
  let first: PreRule | null = null;
  for (const d of drafts) {
    const rule = d.file ? docTypeOfReadError(d.error) : null;
    if (!rule) continue;
    drop.add(d);
    first ??= rule;
  }
  return { rule: drafts.length > 0 && drop.size === drafts.length ? first : null, drop: drop.size === drafts.length ? new Set<T>() : drop };
}
