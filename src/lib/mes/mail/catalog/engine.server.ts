/**
 * מנוע הכללים של קטלוג הדואר: מייל אחד נכנס, קטגוריה אחת יוצאת, עם הכלל שקבע והסיבה במילים.
 *
 * • כללים קבועים קודם, לפי הסדר ב־RULES. הכלל הראשון שתופס קובע.
 * • ה־AI לא נשאל כאן. מה שהוא כבר ענה בניתוב (route.verdict.docType) הוא עוד קלט, ורק כשאף כלל קבוע לא תפס.
 * • הכללים עצמם לא נכתבים פעמיים: כאן רק הסדר והמיפוי לקטגוריה. הבדיקות הן הפונקציות הקיימות
 *   (route.server.ts, pre-rules.ts, po-read.ts), כדי שהקטלוג והקליטה לא יחליטו אחרת על אותו מייל.
 *
 * לא עושה: לא ניגש למסד ולא לרשת. השמירה והמנויים ב־catalog.server.ts.
 */
import { notCustomerOrder } from "@/lib/mes/po-read";
import { orderNumbers } from "@/lib/mes/mail/classify";
import { googleSystemMail, type GateVerdict } from "@/lib/mes/mail/order-gate.server";
import { preRule, type PreRuleKind } from "@/lib/mes/mail/pre-rules";
import { customerErpOrder, orderConfirmation, ourOutgoingSubject } from "@/lib/mes/mail/route.server";
import { signatureImage } from "@/lib/mes/mail/same-mail";
import type { MailCategory } from "@/lib/mes/mail/catalog/categories";

export type CatalogFile = { name: string; mime: string; size: number };

export type CatalogInput = {
  from: string;
  subject: string;
  body: string;
  files: CatalogFile[];
  /** טקסט ה־PDF של כל קובץ (בלי AI). סרוק / תמונה — "" */
  texts: string[];
  /** מה שהניתוב הקיים החליט על המייל (routeMail), כולל מה שה־AI ענה. null — לא נותב */
  route?: {
    decision: "order" | "not_order" | "supplier";
    reason: string;
    role: string;
    verdict: Pick<GateVerdict, "by" | "docType"> | null;
    /** כלל סינון שבמסד (mail-rules.ts) סגר את המייל: הקטגוריה שלו בקטלוג */
    dataCategory?: MailCategory;
  } | null;
  /** מייל בשרשור עם ספק מבלטים (dieSupplierMail) */
  dieThread?: boolean;
  /** הזמנה שמספרה כבר קיים, והשורות שונות (order-update.ts) */
  orderUpdate?: boolean;
};

export type CatalogDecision = { category: MailCategory; rule: string; by: "rule" | "ai"; reason: string };

const GRAPHIC_FILE = /\.(ai|eps|psd|tiff?|indd|cdr)$/i;

/** סוג הקובץ, לעובדות: pdf / image / graphic / signature / other */
export function fileKind(f: CatalogFile): "pdf" | "image" | "graphic" | "signature" | "other" {
  if (signatureImage(f)) return "signature";
  if (GRAPHIC_FILE.test(f.name)) return "graphic";
  if (/pdf/i.test(f.mime) || /\.pdf$/i.test(f.name)) return "pdf";
  if (/^image\//i.test(f.mime) || /\.(jpe?g|png|webp|gif|bmp)$/i.test(f.name)) return "image";
  return "other";
}

/** מסמך לפי מילים בנושא ובשמות הקבצים: חשבונית / תעודת משלוח / הצעת מחיר. "" — לא ברור */
export function docKindByWords(subject: string, fileNames: string[]): "invoice" | "delivery_note" | "quote" | "" {
  const hay = [subject, ...fileNames].join("\n");
  if (/(?<![א-ת])חשבונית|invoice/i.test(hay)) return "invoice";
  if (/תעוד(?:ת|ות)\s*משלוח|packing\s*list|(?<![a-z])PKL[_ -]?\d/i.test(hay)) return "delivery_note";
  if (/הצע(?:ת|ות)\s*מחיר|quotation|(?<![a-z])quote(?![a-z])|מחירון|price\s*list/i.test(hay)) return "quote";
  return "";
}

/** הכללים הקשיחים שלפני ה־AI (pre-rules.ts) → קטגוריה. packing_invoice: לפי המילים, חשבונית או תעודת משלוח */
const PRE_RULE_CATEGORY: Record<PreRuleKind, MailCategory> = {
  recall: "system",
  our_purchase_order: "supplier_po",
  our_document: "other",
  supplier_document: "supplier_confirmation",
  open_orders_report: "open_orders_report",
  status_mail: "other",
  graphics: "graphics",
  packing_invoice: "delivery_note",
  quote: "quote",
  our_quote: "customer_quote",
  quote_request: "customer_quote",
  our_mail: "other",
  thread_reply: "other",
  // כלל שבמסד: הקטגוריה שלו מגיעה מהניתוב (הכלל "data-rule" שלמטה); כאן רק ברירת מחדל
  data_rule: "other",
  customer_heads_up: "other",
};

type Rule = { id: string; test: (m: CatalogInput) => { category: MailCategory; reason: string } | null };

/** הכללים הקבועים, לפי הסדר. כלל חדש נכנס כאן, עם בדיקה ב־_test/db/intake/mail-catalog.test.ts */
const RULES: Rule[] = [
  {
    id: "system-mail",
    test: (m) => {
      const why = googleSystemMail(m.from, m.subject);
      return why ? { category: "system", reason: why } : null;
    },
  },
  {
    // הקליטה פתחה (או תפתח) הצעת הזמנה: הקטלוג לא אומר אחרת ממה שקרה בפועל
    id: "intake-order",
    test: (m) => (m.route?.decision === "order" ? { category: m.orderUpdate ? "order_update" : "customer_order", reason: m.route.reason } : null),
  },
  {
    id: "die-thread",
    test: (m) => (m.dieThread ? { category: "die", reason: m.route?.reason || "שרשור עם ספק מבלטים" } : null),
  },
  {
    // מסמך שאות הזהב שלחה (חשבשבת / GOLD FLOW), לפי הנושא
    id: "our-outgoing-subject",
    test: (m) => {
      const why = ourOutgoingSubject(m.subject);
      if (!why) return null;
      const category: MailCategory = /הזמנת רכש/.test(why) ? "supplier_po" : /חשבונית|Invoice/i.test(why) ? "invoice" : /הצעת מחיר/.test(why) ? "quote" : "delivery_note";
      return { category, reason: why };
    },
  },
  {
    // כיוון המסמך מהטקסט שלו: תעודת משלוח שלנו, הזמנת רכש שלנו לספק, אישור הזמנה של ספק
    id: "document-direction",
    test: (m) => {
      if (customerErpOrder(m.subject)) return null;
      for (const text of m.texts) {
        const why = notCustomerOrder(text);
        if (!why) continue;
        const category: MailCategory = /תעודת משלוח/.test(why) ? "delivery_note" : /הזמנת רכש של אות הזהב/.test(why) ? "supplier_po" : "supplier_confirmation";
        return { category, reason: why };
      }
      return null;
    },
  },
  {
    // כלל סינון שבמסד סגר את המייל בניתוב: הקטגוריה של הכלל, והסיבה עם המספר שלו
    id: "data-rule",
    test: (m) => (m.route?.decision === "not_order" && m.route.dataCategory ? { category: m.route.dataCategory, reason: m.route.reason } : null),
  },
  {
    // אותם כללים קשיחים שסוגרים את המייל בשער (pre-rules.ts), כאן עם הסוג המדויק
    id: "gate-pre-rule",
    test: (m) => {
      const role = m.route?.role === "customer" || m.route?.role === "supplier" || m.route?.role === "both" ? m.route.role : "";
      const names = m.files.filter((f) => fileKind(f) !== "signature").map((f) => f.name);
      const hit = preRule({ subject: m.subject, body: m.body, fileNames: names, texts: m.texts, role, from: m.from });
      if (!hit) return null;
      const category = hit.kind === "packing_invoice" ? docKindByWords(m.subject, names) || "delivery_note" : PRE_RULE_CATEGORY[hit.kind];
      // הסיבה של הניתוב כשהיא אותו כלל עם תוספת מהמסד (הפקע שכבר נפתחה): כך היא מגיעה גם למי שמקבל את המייל
      const routed = m.route?.decision === "not_order" && m.route.reason.startsWith(hit.reason) ? m.route.reason : hit.reason;
      return { category, reason: routed };
    },
  },
  {
    id: "order-confirmation",
    test: (m) =>
      m.route?.role !== "customer" && orderConfirmation(m.subject, m.files.map((f) => f.name))
        ? { category: "supplier_confirmation", reason: "אישור הזמנה של ספק לאות הזהב" }
        : null,
  },
  {
    // רק קבצי גרפיקה (בלי PDF ובלי תמונה שאינה חתימה): קדם דפוס
    id: "graphics-files",
    test: (m) => {
      const kinds = m.files.map(fileKind).filter((k) => k !== "signature");
      return kinds.length > 0 && kinds.every((k) => k === "graphic") ? { category: "graphics", reason: "המייל מכיל רק קבצי גרפיקה" } : null;
    },
  },
];

/** סוג המסמך שהניתוב קבע (ה־AI, או קורא הקובץ) → קטגוריה */
function fromDocType(m: CatalogInput): { category: MailCategory; reason: string } | null {
  const docType = m.route?.verdict?.docType ?? "";
  if (!docType) return null;
  const reason = m.route?.reason ?? "";
  if (docType === "our_purchase_order") return { category: "supplier_po", reason };
  if (docType === "supplier_document") return { category: docKindByWords(m.subject, m.files.map((f) => f.name)) || "supplier_confirmation", reason };
  return null;
}

/** הקטגוריה של מייל אחד */
export function catalogMail(m: CatalogInput): CatalogDecision {
  for (const rule of RULES) {
    const hit = rule.test(m);
    if (hit) return { ...hit, rule: rule.id, by: rule.id === "intake-order" && m.route?.verdict?.by === "xai" ? "ai" : "rule" };
  }
  const typed = fromDocType(m);
  if (typed) return { ...typed, rule: m.route?.verdict?.by === "xai" ? "" : "document-type", by: m.route?.verdict?.by === "xai" ? "ai" : "rule" };
  // לא הזמנה, ואף כלל לא אמר מה כן: לפי המילים בנושא ובשמות הקבצים, אחרת "אחר"
  const words = docKindByWords(m.subject, m.files.map((f) => f.name));
  if (words) return { category: words, rule: "doc-words", by: "rule", reason: m.route?.reason ?? "" };
  return { category: "other", rule: "", by: m.route?.verdict?.by === "xai" ? "ai" : "rule", reason: m.route?.reason ?? "" };
}

export type DocNumber = { kind: "order" | "our_doc"; no: string };

/** מספרי המסמכים שבנושא ובתחילת הגוף: הזמנות של לקוח, ומסמכים שלנו (הזמנת רכש / תעודה / חשבונית שיצאה מאיתנו) */
export function docNumbers(subject: string, body: string): DocNumber[] {
  const out: DocNumber[] = [];
  const add = (kind: DocNumber["kind"], no: string) => {
    const clean = no.trim();
    if (clean && !out.some((d) => d.no === clean)) out.push({ kind, no: clean });
  };
  const ours = /(?:הזמנת רכש|תעודת משלוח|חשבונית(?: מס)?(?: קבלה)?|Invoice|הצעת מחיר|Packing List)\s*(?:מס['׳]?\s*)?([\w/-]*\d[\w/-]*)\s+(?:מאות הזהב|from Gold Letter)/i.exec(subject);
  if (ours) add("our_doc", ours[1]!);
  const erp = customerErpOrder(subject);
  if (erp) add("order", erp);
  for (const no of orderNumbers(`${subject}\n${body.slice(0, 2000)}`)) if (!ours || no !== ours[1]) add("order", no);
  return out.slice(0, 12);
}
