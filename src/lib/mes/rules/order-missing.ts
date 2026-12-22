/**
 * מה חסר בפתיחת הזמנה (בעלים 11.11: "בחוסר של פרמטר בפתיחת הזמנה (או בכל מקום באתר) - צריך לצבוע גם את השורה עצמה - ולא להוריד עד שמכניסים את הפרמטר").
 * אותם כללים כמו בשרת (openPurchaseOrder), כדי שמה שנצבע הוא בדיוק מה שהשמירה תדחה. המסך מחשב את זה מחדש מהערכים בכל ציור,
 * ולכן הצבע יורד מעצמו רק כשהשדה מולא.
 * מ־24.11 (CTO, תוכנית C) גם מה שלא יעבור לחשבשבת (rules/order-hash): מק״ט ארוך או בתווים שאין בקובץ, ומספר הזמנת לקוח מעל 50 — אותה בדיקה
 * ואותה הודעה ראשונה של השרת. שורה בלי מק״ט, תיאור מעל 100 ומחיר שלא נכנס לשורה 24 — החלון של בדיקות חשבשבת בשמירה (CTO 25.11,
 * rules/order-hash-checks), לא כאן: הוא מציע את התיקון (נוסח מקוצר, מחיר להקליד), ושם השרת מסרב באותו כלל.
 */
import { lineHashIssues, orderNoFromRef, orderNoIssue } from "./order-hash";
import { orderQtyIssue, orderQtyRefusal, orderQtyValue } from "./order-qty";

export type OrderHeadField = "customer" | "orderNo" | "sourceRef" | "dueDate";
export type OrderLineField = "qty" | "item" | "itemCode" | "description" | "unitPrice";

export type OrderMissing = {
  head: OrderHeadField[];
  /** לפי מפתח השורה */
  lines: Record<string, OrderLineField[]>;
  /** ההודעה הראשונה, כמו בשרת. "" = לא חסר כלום */
  first: string;
  /** השורה הראשונה עם כמות לא תקינה (שלילית, שבר, לא מספר) ומה שהוקלד בה — המסך מציג אותה בשפה שלו (QA F14) */
  badQty?: { n: number; typed: string };
};

const ISO = /^\d{4}-\d{2}-\d{2}$/;

export function orderMissing(
  head: { customer: string; orderNo: string; orderSource: string; sourceRef: string; dueDate: string; supermarket?: boolean },
  lines: { key: string; itemCode: string; description: string; qty: string | number; unitPrice?: string }[],
): OrderMissing {
  const out: OrderMissing = { head: [], lines: {}, first: "" };
  const say = (text: string) => {
    if (!out.first) out.first = text;
  };
  if (!head.customer.trim()) {
    out.head.push("customer");
    say("חסר שם לקוח");
  }
  const po = head.orderSource === "הזמנת רכש";
  // סופרמרקט (ייצור למלאי): אין מספר הזמנה ואין מקור — המספר האמיתי מגיע במשיכה. בלי הסימון — חובה, כמו תמיד
  const stock = head.supermarket === true;
  // בלי מספר הזמנה, כשהיא לא הזמנת רכש: ההוראה / האישור משמשים כמספר
  if (!stock && !head.orderNo.trim() && (po || !head.sourceRef.trim())) {
    out.head.push("orderNo");
    say("חסר מספר הזמנת הלקוח");
  }
  if (!stock && !po && !head.sourceRef.trim()) {
    out.head.push("sourceRef");
    say(head.orderSource === "הוראה במייל" ? "חסרה ההוראה מהמייל" : "חסר מה שהלקוח אישר");
  }
  if (!ISO.test(head.dueDate)) {
    out.head.push("dueDate");
    say("חסר מועד אספקה צפוי");
  }
  // "1,000" = 1000, כמו בשרת (rules/order-qty)
  const qty = (line: { qty: string | number }) => {
    const n = orderQtyValue(line.qty);
    return Number.isFinite(n) ? n : 0;
  };
  // שורה עם מק״ט או תיאור וכמות שלילית, שבר או לא מספר: נצבעת ונאמרת, לא נשמטת בשקט (QA F14)
  lines.forEach((line, i) => {
    if (!line.itemCode.trim() && !line.description.trim()) return;
    if (!orderQtyIssue(orderQtyValue(line.qty))) return;
    out.lines[line.key] = [...(out.lines[line.key] ?? []), "qty"];
    const typed = String(line.qty).trim();
    if (!out.badQty) out.badQty = { n: i + 1, typed };
    say(orderQtyRefusal(i + 1, typed));
  });
  const counted = lines.filter((line) => qty(line) > 0);
  if (!counted.length) {
    // אין אף שורה עם כמות: הכמות בכל השורות נצבעת
    for (const line of lines) out.lines[line.key] = ["qty"];
    say("צריך לפחות שורה אחת עם כמות");
  }
  for (const line of counted) {
    if (!line.itemCode.trim() && !line.description.trim()) {
      out.lines[line.key] = [...(out.lines[line.key] ?? []), "item"];
      say("לכל שורה צריך מק״ט או תיאור");
    }
  }
  // מה שלא יעבור לחשבשבת: כמו openPurchaseOrder — כל שורה עם כמות, ואז מספר ההזמנה
  for (const line of counted) {
    const description = line.description.trim() || line.itemCode.trim();
    if (!description) continue;
    const hard = lineHashIssues({ itemCode: line.itemCode, description, unitPrice: line.unitPrice ?? "", qty: qty(line) }, { label: `שורה ${lines.indexOf(line) + 1}` }).filter((i) => i.hard);
    for (const issue of hard) {
      const field = issue.field as OrderLineField;
      if (!out.lines[line.key]?.includes(field)) out.lines[line.key] = [...(out.lines[line.key] ?? []), field];
    }
    if (hard[0]) say(hard[0].text);
  }
  const orderNo = stock ? "" : head.orderNo.trim() || (po ? "" : orderNoFromRef(head.sourceRef));
  const badNo = orderNo ? orderNoIssue(orderNo) : null;
  if (badNo) {
    if (!out.head.includes("orderNo")) out.head.push("orderNo");
    say(badNo.text);
  }
  return out;
}

export const NOTHING_MISSING: OrderMissing = { head: [], lines: {}, first: "" };
