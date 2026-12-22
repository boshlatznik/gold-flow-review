/**
 * מיון אוטומטי של תור הקליטה (בעלים 24.11.2026, דרך ה־CTO): בלי שאלות כן / לא להבעלים.
 *   • draft   — כל הזמנה חדשה של לקוח: נפתחת לה טיוטת הזמנה, ועובדת המשרד מקבלת הודעה. בלי סף ביטחון (בעלים 26.11.2026:
 *               "קליטת ההזמנות היא לטיוטות... אתה צריך לשים בטיוטות כל הזמנה"). טיוטה אינה הזמנה: שום דבר לא נפתח, מאושר או נשלח בלי אדם.
 *               נשאר הצעה רק כשטיוטה לא יכולה להיות נכונה, והסיבה כתובה על ההצעה (ראו triageIntake).
 *   • dismiss — לא רלוונטי (גרפיקה, אישור הדמיה, דוח / התראה, מייל פנימי, מסמך ספק) ואין בו שום סימן של הזמנה: נסגר עם הסיבה ביומן, וניתן להחזיר.
 *   • review  — כל השאר: נשאר לעובדת המשרד ברשימת "לבדיקה". לא נסגר לבד ולא מגיע להבעלים.
 *   • keep    — עדכון / הוראה / שרשור על הזמנה קיימת וכל סוג שאינו "הזמנה חדשה": המסלול הקיים, בלי שינוי.
 *
 * הכלל אסימטרי בכוונה: הזמנה שנסגרת בטעות יקרה הרבה יותר מפריט שנשאר בתור. לכן "לא רלוונטי" רק כשאין אף סימן הזמנה
 * (אין מספר הזמנה, אין שורה עם כמות, השער לא מצא פריטים). כל מה שמגן מפני הזמנה כפולה נשאר: הזמנה שכבר קיימת, חשד לכפילות,
 * ומייל בלי מספר הזמנה משולח שאינו לקוח מוכר.
 * TRIAGE.draftScore = 0: אין סף. הבדיקה לאחור (scripts/intake-triage-backtest.ts) עדיין יכולה להריץ עם סף, כדי להשוות.
 *
 * טהור: לא ניגש למסד, לא קורא קבצים ולא שואל AI — עובד רק על מה שכבר נשמר עם ההצעה, ולכן אותה פונקציה משמשת גם בבדיקה לאחור.
 * שלב 1 (PR זה): הכלל והבדיקה לאחור בלבד. שום דבר לא נסגר ולא נפתח עד שלבים 2–3 (מתג, shadow, פעולה).
 */
import type { PulledOrder } from "@/lib/mes/po-read";
import { scoreOrder } from "@/lib/mes/mail/confidence";
import { approvalLanguage, replyOwnText } from "@/lib/mes/mail/approval-reply";
import { graphicReason } from "@/lib/mes/mail/order-files";

/** גרסת הכלל: נשמרת עם כל החלטה (יומן, בדיקה לאחור), כדי שאפשר יהיה לדעת איזה כלל החליט */
export const TRIAGE_RULE_VERSION = "2";

export { TRIAGE_BY } from "@/lib/mes/rules/triage-by";

/** הסף לטיוטה אוטומטית: 0 — אין סף, כל הזמנה חדשה של לקוח נפתחת כטיוטה (בעלים 26.11.2026). עד אז 0.85 */
export const TRIAGE = { draftScore: 0 } as const;

/** הדומיין שלנו (partners.server.ts OWN_DOMAIN): מייל ממנו הוא מייל פנימי */
const OUR_DOMAIN = "plant.example";

/** קוד האזהרה: אין מספר הזמנה והשולח אינו לקוח מוכר */
export const TRIAGE_WARN_NO_ORDER_NO = "noOrderNo";

export type TriageDecision = "draft" | "dismiss" | "review" | "keep";
/** למה "לא רלוונטי" (או מה מונע טיוטה) */
export type TriageCategory = "graphics" | "approval" | "report" | "internal" | "supplier" | "not_customer_doc" | "";

export const TRIAGE_CATEGORY_HE: Record<Exclude<TriageCategory, "">, string> = {
  graphics: "גרפיקה / קדם דפוס",
  approval: "אישור הדמיה / גרפיקה",
  report: "דוח / סטטוס / התראה",
  internal: "מייל פנימי",
  supplier: "מייל של ספק",
  not_customer_doc: "לא מסמך הזמנה של לקוח",
};

type OrderPart = Pick<PulledOrder, "customer" | "taxId" | "orderNo" | "lines" | "readBy" | "totalsCheck" | "linesCheck" | "docTypeWarning" | "disagreement">;

export type TriageInput = {
  /** סוג ההצעה (mail_proposals.kind) */
  kind: string;
  subject: string;
  /** כתובת השולח */
  from: string;
  /** תחילת גוף המייל (mail_messages.excerpt) — לזיהוי תגובת "מאושר להדפסה" */
  body?: string;
  /** התפקיד של השולח ברשימת הלקוחות / הספקים (mail_routes.role): customer / supplier / both / "" */
  senderRole?: string;
  /** הקבצים של המייל (שמות בלבד) */
  files: { name: string; mime?: string }[];
  /** החלטת השער ששמורה עם ההצעה (payload.gate) */
  gate?: { isOrder?: boolean; docType?: string; by?: string; reason?: string; customer?: string; orderNo?: string; items?: unknown[] } | null;
  /** ההזמנה שנקראה (payload.order) */
  order?: Partial<OrderPart> | null;
  /** הקובץ שנקרא ("" — גוף המייל) */
  file?: string;
  /** ההזמנה כבר קיימת (payload.update) */
  known?: { kind?: string } | null;
  /** חשדות כפילות חלשים (payload.duplicates) */
  duplicates?: number;
  /** לקוח חדש מחו״ל שעוד לא קיים במערכת (payload.customerNew): נפתח רק אחרי אישור מנהל */
  customerNew?: boolean;
  /** הציון ששמור עם ההצעה (payload.confidence.score); חסר — מחושב מחדש */
  confidence?: number | null;
};

export type TriageSignals = {
  orderNo: boolean;
  /** שורות עם כמות חיובית */
  qtyLines: number;
  /** שורות עם מק״ט וכמות */
  codedLines: number;
  customer: boolean;
  gateItems: number;
  /** סימן כלשהו להזמנה: מספר, שורה עם כמות או פריטים שהשער מצא */
  orderSignal: boolean;
  /** מנהל סימן "זו הזמנה" */
  forced: boolean;
};

export type Triage = {
  decision: TriageDecision;
  category: TriageCategory;
  score: number;
  /** למה, במילים (ליומן ולמסך) */
  reasons: string[];
  /** אזהרות שנשארות על הטיוטה (קודים; הטקסט ב־t() triage.warn.*). החלטה 29.11.2026: אין מספר הזמנה משולח לא מוכר — טיוטה עם אזהרה */
  warnings?: string[];
  signals: TriageSignals;
  version: string;
};

const qtyOf = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : 0;
};

const REPORT_SUBJECT =
  /דו["״']?ח|(?<![א-ת])סטטוס|תזכורת|התראה|הזמנות\s+פתוחות|אספקות\s+פתוחות|מוכן\s+למשלוח|(?<![a-z])(?:report|status|reminder|notification|alert|open\s+orders|newsletter|webinar|unsubscribe)(?![a-z])/i;
const GRAPHIC_SUBJECT = /גרפיק|הגה[הת]|סקיצ|הדמי|קדם\s*דפוס|(?<![a-z])(?:artwork|proof|prepress|pre-press|dieline|mock-?up)(?![a-z])/i;
const APPROVAL_SUBJECT = /אישור\s+(?:גרפיקה|הדמיה|סקיצה|הגהה|קובץ|עיצוב)|(?<![a-z])(?:approval|approved)(?![a-z])/i;
/** שם קובץ של קדם דפוס / הגהה (כמו prepress-files.ts, בלי לייבא אותו: הוא מושך את המסד דרך order-update) */
const PREPRESS_NAME = /prepress|pre-press|הגה[הת]|(?<![a-z])proof(?![a-z])|סקיצ|הדמי|artwork|dieline|דיילין/i;
/** סוגי מסמך שהשער אמר שאינם הזמנת לקוח */
const NOT_CUSTOMER_DOC = new Set(["our_purchase_order", "supplier_document", "other_topic", "not_order"]);

/** "מערכת" שסימנה "זו הזמנה" — מנהל אמר שזו הזמנה: לא נסגר לבד */
const forcedByManager = (gate: TriageInput["gate"]) => gate?.by === "rule" && /סימן\s+"?זו הזמנה/.test(String(gate?.reason ?? ""));

export function triageSignals(input: TriageInput): TriageSignals {
  const o = input.order ?? null;
  const lines = Array.isArray(o?.lines) ? o!.lines! : [];
  const qtyLines = lines.filter((l) => qtyOf(l?.qty) > 0).length;
  const codedLines = lines.filter((l) => qtyOf(l?.qty) > 0 && String(l?.itemCode ?? "").trim() && String(l?.itemCode ?? "").trim() !== "—").length;
  const orderNo = Boolean(String(o?.orderNo ?? "").trim() || String(input.gate?.orderNo ?? "").trim());
  const gateItems = Array.isArray(input.gate?.items) ? input.gate!.items!.length : 0;
  return {
    orderNo,
    qtyLines,
    codedLines,
    customer: Boolean(String(o?.customer ?? "").trim() || String(o?.taxId ?? "").trim()),
    gateItems,
    orderSignal: orderNo || qtyLines > 0 || gateItems > 0,
    forced: forcedByManager(input.gate),
  };
}

/** מה המייל, כשהוא לא הזמנה: הקטגוריה הראשונה שמתאימה. "" — אין קטגוריה של "לא רלוונטי" */
export function triageCategory(input: TriageInput): TriageCategory {
  const from = String(input.from ?? "").trim().toLowerCase();
  const subject = String(input.subject ?? "");
  const own = replyOwnText(input.body ?? "");
  const files = input.files ?? [];
  const graphicFiles = files.length > 0 && files.every((f) => Boolean(graphicReason({ name: f.name, mime: f.mime ?? "" })) || PREPRESS_NAME.test(f.name));
  if (from.endsWith(`@${OUR_DOMAIN}`)) return "internal";
  if (input.senderRole === "supplier") return "supplier";
  if (approvalLanguage(own) === "print" || APPROVAL_SUBJECT.test(subject)) return "approval";
  if (GRAPHIC_SUBJECT.test(subject) || graphicFiles) return "graphics";
  if (approvalLanguage(own) === "bare") return "approval";
  if (REPORT_SUBJECT.test(subject)) return "report";
  if (input.gate?.docType && NOT_CUSTOMER_DOC.has(input.gate.docType)) return "not_customer_doc";
  return "";
}

/** נושא של העברה: FW: / Fwd: / הועבר / העברה */
const FORWARD_SUBJECT = /(?:^|[\s:[(])(?:fw|fwd)\s*:|הועבר|(?<![א-ת])העבר(?:ה|ת)?\s*:/i;
/** המילה הזמנה / order / PO בנושא ("הזמנה לפי הדמיה מאושרת") */
const ORDER_SUBJECT = /הזמנ|(?<![a-z])(?:order|p\.?o\.?)(?![a-z])/i;
/** הקטגוריות שקובץ שאינו גרפיקה / העברה / "הזמנה" בנושא מטילים בהן ספק. ספק ומסמך שאינו של לקוח — לא (חשבונית של ספק היא PDF) */
const DOUBT_CATEGORIES = new Set<TriageCategory>(["internal", "report", "approval", "graphics"]);

/** קובץ שאינו גרפיקה / קדם דפוס (PDF, Excel, Word, תמונה): אולי הזמנה שלא נקראה */
export function nonGraphicFiles(files: TriageInput["files"]): number {
  return (files ?? []).filter((f) => String(f.name ?? "").trim() && !graphicReason({ name: f.name, mime: f.mime ?? "" }) && !PREPRESS_NAME.test(f.name)).length;
}

/** למה לא לסגור מייל בקטגוריה הזו, למרות שאין סימן הזמנה. "" — אין ספק */
export function closeDoubt(input: TriageInput, category: TriageCategory): string {
  if (!DOUBT_CATEGORIES.has(category)) return "";
  const subject = String(input.subject ?? "");
  if (FORWARD_SUBJECT.test(subject)) return "המייל הועבר";
  // "הזמנות פתוחות" / open orders הוא שם של דוח, לא הזמנה
  if (ORDER_SUBJECT.test(subject.replace(/הזמנות\s+פתוחות|open\s+orders/gi, " "))) return "בנושא כתוב הזמנה";
  const files = nonGraphicFiles(input.files);
  if (files) return `יש ${files === 1 ? "קובץ" : `${files} קבצים`} שאינו גרפיקה ולא נקרא כהזמנה`;
  return "";
}

export function triageIntake(input: TriageInput, opts: { draftScore?: number } = {}): Triage {
  const draftScore = opts.draftScore ?? TRIAGE.draftScore;
  const signals = triageSignals(input);
  const o = input.order ?? null;
  const score =
    typeof input.confidence === "number" && Number.isFinite(input.confidence)
      ? input.confidence
      : scoreOrder({ order: (o as OrderPart | null) ?? null, file: input.file ?? "", known: input.known ? { kind: String(input.known.kind ?? "") } : null, duplicates: input.duplicates ?? 0 }).score;
  const base = { score, signals, version: TRIAGE_RULE_VERSION };
  if (input.kind !== "new_order") return { ...base, decision: "keep", category: "", reasons: [`סוג ${input.kind || "—"}: המסלול הקיים`] };

  const category = triageCategory(input);
  if (signals.forced) return { ...base, decision: "review", category, reasons: ['מנהל סימן "זו הזמנה": לא נסגר לבד'] };

  // לא רלוונטי: יש קטגוריה, ואין אף סימן הזמנה — וגם לא מייל שאולי הוא הזמנה שהקורא לא הצליח לקרוא (ביקורת ה־CTO על #142):
  // מייל פנימי / דוח / אישור / גרפיקה עם קובץ שאינו גרפיקה, נושא של העברה (FW / Fwd / הועבר), או המילה הזמנה בנושא — לבדיקה, לא נסגר
  const doubt = category ? closeDoubt(input, category) : "";
  if (category && !signals.orderSignal && doubt) {
    return { ...base, decision: "review", category, reasons: [`נראה כמו ${TRIAGE_CATEGORY_HE[category]}, אבל ${doubt}: לבדיקה, לא נסגר`] };
  }
  if (category && !signals.orderSignal) {
    return { ...base, decision: "dismiss", category, reasons: [`לא רלוונטי: ${TRIAGE_CATEGORY_HE[category]}`, "אין מספר הזמנה, אין שורות עם כמות"] };
  }

  // טיוטה: כל הזמנה חדשה של לקוח. נשאר הצעה ("לבדיקה") רק כשטיוטה לא יכולה להיות נכונה — עם הסיבה:
  // אין לקוח / אין שורות (אין ממה לפתוח), אולי זו לא הזמנה של לקוח (השער, הקורא, סוג המסמך), או שיש סכנה להזמנה כפולה
  const missing: string[] = [];
  if (draftScore > 0 && score < draftScore) missing.push(`ביטחון ${Math.round(score * 100)}% (סף ${Math.round(draftScore * 100)}%)`);
  if (!signals.customer) missing.push("לקוח לא זוהה");
  if (input.customerNew) missing.push("לקוח חדש מחו״ל שלא קיים במערכת: נפתח רק אחרי אישור מנהל");
  if (!signals.qtyLines) missing.push("לא נקראו שורות עם כמות");
  // בעלים 29.11.2026: אין מספר הזמנה משולח לא מוכר — נפתח כטיוטה עם אזהרה (לא הצעה)
  const warnings: string[] = [];
  if (!signals.orderNo && input.senderRole !== "customer" && input.senderRole !== "both") warnings.push(TRIAGE_WARN_NO_ORDER_NO);
  if (input.gate && input.gate.isOrder === false) missing.push("השער אמר שזו לא הזמנה");
  if (o?.docTypeWarning) missing.push("הקורא אמר שזו לא הזמנת לקוח");
  if (o?.disagreement) missing.push("השער והקורא חלוקים");
  if (input.known) missing.push("ההזמנה כבר קיימת");
  if ((input.duplicates ?? 0) > 0) missing.push("חשד לכפילות");
  if (o?.linesCheck && o.linesCheck.ok === false) missing.push("חסרות שורות מול המסמך");
  if (category === "supplier" || category === "not_customer_doc" || category === "graphics" || category === "approval") missing.push(`נראה כמו ${TRIAGE_CATEGORY_HE[category]}`);
  if (!missing.length) return { ...base, decision: "draft", category, reasons: ["הזמנה חדשה של לקוח: נפתחת כטיוטה"], ...(warnings.length ? { warnings } : {}) };
  return { ...base, decision: "review", category, reasons: missing };
}
