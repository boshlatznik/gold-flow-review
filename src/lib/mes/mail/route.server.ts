/**
 * ניתוב מייל נכנס לפני ה־AI — לפי מי השולח ומה במסמך, כדי לא להכשיל את המודל ולא לשאול שאלות מיותרות:
 * 1. דואר מערכת של Google — לא הזמנה (בלי AI).
 * 2. מסמך שהכיוון שלו ברור מהטקסט (הזמנת רכש שלנו לספק, אישור הזמנה של ספק, תעודת משלוח שלנו) — לא הזמנה, בלי AI.
 *    הזמנת רכש שלנו לספק מלמדת: הספק נכנס לרשימה (לקוח קיים — הופך ל"לקוח וגם ספק").
 * 3. השולח (במייל שהועבר מתיבה שלנו — השולח המקורי) או ח.פ. במסמך — ברשימה:
 *    ספק בלבד — "שרשור מספק", לא נבדק כהזמנת לקוח (בלי AI) ·
 *    לקוח וגם ספק — שאלת כיוון למודל · לקוח בלבד — שאלה: הזמנה או נושא אחר.
 *    לפני השאלה ל־AI: הכללים הקשיחים (pre-rules.ts) — דוח הזמנות פתוחות, סטטוס, גרפיקה, חשבונית, הצעת מחיר, תגובה בשרשור של הזמנה קיימת.
 * 4. לא ברשימה — השאלה המלאה (מי הנפיק את המסמך ולמי, ואז אם זו הזמנה).
 * איש הקשר נספר לשותף בכל מייל (learn). null — המודל לא ענה (המייל נשאר בתיבה לפעם הבאה).
 */
import { notCustomerOrder } from "@/lib/mes/po-read";
import { signatureImage } from "@/lib/mes/mail/same-mail";
import { ourNoteFile } from "@/lib/mes/rules/note-mail";
import { replyRecipient } from "@/lib/mes/mail/send.server";
import { fileTexts, gateOrder, googleSystemMail, type Example, type GateInput, type GateQuestion, type GateVerdict } from "@/lib/mes/mail/order-gate.server";
import { hardRule } from "@/lib/mes/mail/pre-rules.server";
import {
  domainOf,
  findPartner,
  isInternal,
  loadPartners,
  noteContact,
  notePartner,
  partnerByName,
  ROLE_LABEL,
  supplierNameInOurPo,
  supplierTaxInOurPo,
  taxIdsIn,
  type Partner,
  type PartnerRole,
} from "@/lib/mes/mail/partners.server";

/**
 * נושא של מסמך שאות הזהב שלחה (מחשבשבת: "<סוג מסמך> <מספר> מאות הזהב תעשיות…") — לא הזמנה של לקוח. הסיבה, או "".
 * גם כשהועבר / נענה (FW: / RE:) — זה עדיין המסמך שלנו.
 */
export function ourOutgoingSubject(subject: string): string {
  const s = String(subject ?? "").replace(/^\s*((fwd?|fw|re|הועבר|השב)\s*:\s*)+/i, "");
  // תעודה באנגלית שיצאה מ־GOLD FLOW (rules/note-mail): "Packing List P00001/26 from Gold Letter"
  const packing = /Packing List\s+([\w/-]*\d[\w/-]*)\s+from Gold Letter/i.exec(s);
  if (packing) return `זה מסמך שאות הזהב שלחה (Packing List ${packing[1]}), לא הזמנה של לקוח`;
  // כמה תעודות במייל אחד (rules/note-mail notesMailContent): "תעודות משלוח M00092/26, M00093/26 מאות הזהב"
  const many = /(תעודות משלוח|Packing Lists)\s+([\w/-]*\d[\w/-]*(?:\s*,\s*[\w/-]*\d[\w/-]*)+)\s+(?:מאות הזהב|from Gold Letter)/i.exec(s);
  if (many) return `זה מסמך שאות הזהב שלחה (${many[1]} ${many[2]}), לא הזמנה של לקוח`;
  const m = /(הזמנת רכש|תעודת משלוח|חשבונית(?: מס)?(?: קבלה)?|Credit Invoice|Invoice|הצעת מחיר)\s*(?:מס['׳]?\s*)?([\w/-]*\d[\w/-]*)\s+מאות הזהב/i.exec(s);
  if (!m) return "";
  return m[1] === "הזמנת רכש" ? `זו הזמנת רכש של אות הזהב לספק (${m[2]}), לא הזמנה של לקוח` : `זה מסמך שאות הזהב שלחה (${m[1]} ${m[2]}), לא הזמנה של לקוח`;
}

/**
 * לקוח ענה לתעודה שיצאה מ־GOLD FLOW וצירף קובץ חדש, למשל הזמנה חדשה מתוך אותו שרשור: הנושא עדיין שלנו, אבל הקובץ לא.
 * נבדק כמו כל מייל. בלי זה הוא נסגר על הנושא בלבד, וגם שליחה חוזרת של אותו קובץ נחסמת ככפילות. תעודה מחשבשבת נשארת כמו שהייתה.
 */
export function newFileOnOurNote(subject: string, files: { name: string; size: number }[]): boolean {
  if (!/^\s*(?:(?:re|השב|תשובה)\s*:\s*)+(?:תעודת משלוח|Packing List) [MP]\d+\/\d{2} /i.test(String(subject ?? ""))) return false;
  return files.some((f) => !signatureImage(f) && !ourNoteFile(f.name));
}

/**
 * הזמנה מ־ERP של לקוח שבה אות הזהב היא הספק (NextERP של לקוח ד: "הזמנת יצור מספק No 73/051103 : אות הזהב").
 * מספר ההזמנה, או "".
 */
export function customerErpOrder(subject: string): string {
  const s = String(subject ?? "").replace(/^\s*((fwd?|fw|re|הועבר|השב)\s*:\s*)+/i, "").replace(/^NextERP\s*:\s*/i, "");
  const m = /הזמנת\s+(?:יי?צור|רכש|טובין)\s+מספק\s+(?:No\.?\s*)?([\w/-]*\d[\w/-]*)\s*:\s*אות\s+הזהב/i.exec(s);
  return m ? m[1]! : "";
}

/** אישור הזמנה (נושא "אישור הזמנה…", קובץ OrderConfirmation / אישור הזמנה) — מסמך של מי שמוכר, לא הזמנה של לקוח */
export function orderConfirmation(subject: string, fileNames: string[]): boolean {
  const s = String(subject ?? "").replace(/^\s*((fwd?|fw|re|הועבר|השב)\s*:\s*)+/i, "").trim();
  return /^אישור\s+הזמנה/.test(s) || /^order\s+confirmation/i.test(s) || fileNames.some((n) => /orderconfirmation|order[ _-]confirmation|אישור[ _-]?הזמנה/i.test(n));
}

export type RouteDecision = {
  /** order — הזמנה של לקוח · not_order — לא הזמנה · supplier — שרשור מספק בלבד */
  decision: "order" | "not_order" | "supplier";
  reason: string;
  /** השולח האמיתי (במייל מועבר — מכותרות ההעברה) */
  sender: string;
  partner: Pick<Partner, "id" | "name" | "role"> | null;
  role: PartnerRole | "";
  /** none — הוחלט בלי AI */
  question: GateQuestion | "none";
  verdict: GateVerdict | null;
  learned: string[];
  /** כלל סינון שבמסד (mail-rules.ts) סגר את המייל: הכלל והקטגוריה שלו */
  dataRule?: { id: string; category: string };
};

function asVerdict(decision: RouteDecision): GateVerdict {
  return decision.verdict ?? { isOrder: false, reason: decision.reason, customer: "", orderNo: "", items: [], by: "rule" };
}

/** ההחלטה כשער: כמו gateOrder (isOrder, reason), לקליטה הקיימת */
export function routeVerdict(decision: RouteDecision): GateVerdict {
  const v = asVerdict(decision);
  return decision.decision === "order" ? v : { ...v, isOrder: false, reason: decision.reason };
}

export async function routeMail(
  plantId: string,
  input: GateInput,
  examples: Example[],
  opts: { learn?: boolean; texts?: string[]; refs?: string[] } = {},
): Promise<RouteDecision | null> {
  const learn = opts.learn !== false;
  const sender = replyRecipient(input.from, input.body);
  const base = { sender, partner: null, role: "" as const, question: "none" as const, verdict: null, learned: [] as string[] };
  const system = googleSystemMail(input.from, input.subject);
  if (system) return { ...base, decision: "not_order", reason: system };

  // מסמך יוצא שלנו לפי הנושא (חשבשבת: "<ספק> - הזמנת רכש 14356 מאות הזהב…", "תעודת משלוח 83283 מאות הזהב…") — בלי AI
  const outgoing = ourOutgoingSubject(input.subject);
  if (outgoing && !newFileOnOurNote(input.subject, input.files)) return { ...base, decision: "not_order", reason: outgoing };

  // הזמנה מה־ERP של הלקוח, אות הזהב הספק — הנושא אומר מי קונה ממי
  const erpNo = customerErpOrder(input.subject);
  // כיוון המסמך מהטקסט עצמו — בלי AI
  const texts = opts.texts ?? (await fileTexts(input.files));
  for (const text of erpNo ? [] : texts) {
    const notOrder = notCustomerOrder(text);
    if (!notOrder) continue;
    const learned: string[] = [];
    const tax = supplierTaxInOurPo(text);
    if (learn && tax && /הזמנת רכש של אות הזהב לספק/.test(notOrder)) {
      const p = await notePartner(plantId, { name: supplierNameInOurPo(text), taxId: tax, role: "supplier", by: "הזמנת רכש שלנו" });
      if (p) learned.push(`${p.name} — ${ROLE_LABEL[p.role]}`);
    }
    return { ...base, decision: "not_order", reason: notOrder, learned };
  }

  const book = await loadPartners(plantId);
  const taxIds = texts.flatMap(taxIdsIn);
  // השולח, ח.פ. במסמך, ואחרון — שם החברה שמופיע במסמך או בגוף (שולח מ־gmail)
  const strong = findPartner(book, { email: isInternal(sender) ? "" : sender, taxIds });
  const partner = strong ?? partnerByName(book, [...texts, input.subject, input.body.slice(0, 4000)]);
  const who = partner ? { id: partner.id, name: partner.name, role: partner.role } : null;
  // איש הקשר נקשר רק כשהשולח זוהה בוודאות (כתובת / דומיין / ח.פ.) — שם במסמך יכול להיות של יעד האספקה
  if (strong && learn && !isInternal(sender)) await noteContact(plantId, strong.id, { email: sender, name: sender === input.from ? input.fromName : "" });

  if (partner?.role === "supplier") {
    return { ...base, partner: who, role: "supplier", decision: "supplier", reason: `${partner.name} ברשימת הספקים — שרשור מספק לא נבדק כהזמנת לקוח` };
  }
  // כללים קשיחים לפני ה־AI (mail/pre-rules.ts): ביטול שליחה, מסמכים שלנו, דוח הזמנות פתוחות, סטטוס, גרפיקה, חשבונית, הצעת מחיר,
  // מסמך מכירה של ספק, ותגובה בשרשור של הזמנה שכבר יש לה פקע. הזמנת ייצור מה־ERP של לקוח נסגרת רק כתגובה בשרשור
  const hard = await hardRule(plantId, { subject: input.subject, body: input.body, files: input.files, texts, partner, refs: opts.refs, from: input.from });
  if (hard && (!erpNo || hard.kind === "thread_reply" || hard.kind === "recall")) {
    // כלל סינון שבמסד: מונה ושעה אחרונה (לא בבדיקה בלבד), והקטגוריה שלו לקטלוג הדואר
    if (hard.kind === "data_rule" && hard.ruleId && learn) {
      const { noteRuleHit } = await import("@/lib/mes/mail/mail-rules.server");
      await noteRuleHit(plantId, hard.ruleId).catch(() => undefined);
    }
    return {
      ...(hard.kind === "data_rule" && hard.category ? { dataRule: { id: hard.ruleId ?? "", category: hard.category } } : {}),
      ...base, partner: who, role: partner?.role ?? "", decision: "not_order", reason: hard.reason,
      verdict: { isOrder: false, reason: hard.reason, customer: "", orderNo: "", items: [], by: "rule", docType: hard.docType },
    };
  }
  if (erpNo) {
    const customer = partner?.customerName || partner?.name || "";
    const reason = `הזמנת ייצור של ${partner?.name || "הלקוח"} מאות הזהב כספק (${erpNo})`;
    return {
      ...base, partner: who, role: partner?.role ?? "", decision: "order", reason,
      verdict: { isOrder: true, reason, customer, orderNo: erpNo, items: [], by: "rule", docType: "customer_order" },
    };
  }
  // אישור הזמנה ממי שאינו לקוח בלבד — מסמך של ספק אלינו
  if (partner?.role !== "customer" && orderConfirmation(input.subject, input.files.map((f) => f.name))) {
    return { ...base, partner: who, role: partner?.role ?? "", decision: "not_order", reason: "אישור הזמנה של ספק לאות הזהב — לא הזמנה של לקוח" };
  }
  const question: GateQuestion = !partner ? "full" : partner.role === "both" ? "direction" : "topic";
  const context = partner
    ? `${partner.name} — ${ROLE_LABEL[partner.role]}${partner.taxId ? ` (ח.פ. ${partner.taxId})` : ""}.`
    : domainOf(sender)
      ? `הדומיין ${domainOf(sender)} לא ברשימה.`
      : "";
  // החלטות קודמות על אותו שולח (למשל דחייה של כפילות) לא מלמדות על מייל חדש של לקוח מוכר
  const dom = domainOf(sender);
  const fair = partner ? examples.filter((e) => e.sender.toLowerCase() !== sender && !(dom && e.sender.toLowerCase().endsWith(`@${dom}`))) : examples;
  const verdict = await gateOrder({ ...input, question, context }, fair);
  if (!verdict) return null;
  const decision: RouteDecision = {
    ...base,
    partner: who,
    role: partner?.role ?? "",
    question,
    verdict,
    decision: verdict.isOrder ? "order" : "not_order",
    reason: verdict.reason,
  };
  return decision;
}

/** ההחלטה נרשמת (לדוח לאישור המנהל וללמידה). אותו מייל שוב — מתעדכן, וסימון המנהל נשאר */
export async function recordRoute(plantId: string, messageKey: string, mail: { from: string; subject: string }, route: RouteDecision, result?: unknown): Promise<void> {
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  await sql`
    insert into mail_routes (id, plant_id, message_key, from_address, original_sender, subject, partner_id, partner_name, role, decision, reason, question, ai_model, result)
    values (${crypto.randomUUID()}, ${plantId}, ${messageKey.slice(0, 300)}, ${mail.from}, ${route.sender}, ${mail.subject.slice(0, 300)},
            ${route.partner?.id ?? ""}, ${route.partner?.name ?? ""}, ${route.role}, ${route.decision}, ${route.reason.slice(0, 400)},
            ${route.question}, ${route.verdict?.by === "xai" ? "xai" : ""}, ${result === undefined ? null : JSON.stringify(result)}::jsonb)
    on conflict (plant_id, message_key) do update set original_sender = excluded.original_sender, partner_id = excluded.partner_id,
      partner_name = excluded.partner_name, role = excluded.role, decision = excluded.decision, reason = excluded.reason,
      question = excluded.question, ai_model = excluded.ai_model, result = coalesce(excluded.result, mail_routes.result)
  `;
}
