/**
 * מה שנכנס להזמנה כך שיעבור לחשבשבת (CTO 24.11.2026, תוכנית C): הגבולות מ־rules/hash-limits (מקור אחד, אותו מקור של הקובץ והבדיקה לפני
 * השליחה), ונבדקים רק על טקסט חדש או שהשתנה — לעולם לא בדיעבד (ברירת המחדל שאושרה). hard = השמירה נדחית: המסך צובע את השדה לפני, והשרת
 * דוחה באותה הודעה. soft = הערה בלבד: מה שקורה בשליחה (נחתך בגבול מילה, מתפצל) — rules/hash-fit עושה את זה ממילא.
 * מ־25.11 (CTO, "הגנה מלאה בפתיחת ההזמנה", rules/order-hash-checks) שורה בלי מק״ט, תיאור מעל 100 ומחיר שלא נכנס לשורה 24 נחסמים שם
 * (orderHashRefusal, והחלון שבמסך מציע את התיקון בשמירה) — לא כאן, כדי שלכל בעיה תהיה הודעה אחת. כאן רק מה שהבדיקה ההיא לא רואה: מק״ט
 * ארוך מ־20 או בתווים שאין בקובץ, ומספר הזמנת לקוח מעל 50 (hard); תו בתיאור שאין בקובץ, כמות שתפוצל (soft).
 * שמות, כתובות וטלפונים של לקוח: soft בלבד — הנהג, המפה והמייל צריכים את הטקסט המלא; בחשבשבת הם נחתכים בגבול מילה עם הערה.
 * טהור: המסך והשרת טוענים אותו.
 */
import { clean, fileLength, HESHIN, IMOVEIN, keyIssue, lostChars, QTY_LINE_MAX, REF_DIGITS, safeCut } from "./hash-limits";

export type HashIssueField = "itemCode" | "description" | "details" | "unitPrice" | "qty" | "orderNo" | "customer" | "address" | "city" | "phone" | "email" | "contact";
export type HashIssue = { field: HashIssueField; hard: boolean; text: string };

/** details — "פרטים" של השורה (orders.lot): בלי השדה לא נבדק */
export type HashLineInput = { itemCode: string; description: string; unitPrice: string; qty: number; details?: string };
/** אילו שדות השתנו בשורה קיימת. בלי — שורה חדשה, הכל נבדק */
export type HashChanged = Partial<Record<"itemCode" | "description" | "unitPrice" | "details", boolean>>;

const n = (value: number) => value.toLocaleString("en-US");

/** מה בשורה לא יעבור לחשבשבת, מעבר לבדיקות של order-hash-checks. label — "שורה 2" / "פקע 1003512", לפני ההודעה */
export function lineHashIssues(line: HashLineInput, opts: { changed?: HashChanged; label?: string } = {}): HashIssue[] {
  const out: HashIssue[] = [];
  const touched = (field: keyof HashChanged) => !opts.changed || Boolean(opts.changed[field]);
  const at = opts.label ? `${opts.label}: ` : "";
  if (touched("itemCode")) {
    // ריק / "—" / אפסים: "חסר מק״ט" של order-hash-checks
    const issue = keyIssue("itemCode", line.itemCode);
    if (issue === "long") {
      out.push({ field: "itemCode", hard: true, text: `${at}מק״ט עד ${IMOVEIN.itemCode.len} תווים בחשבשבת (עכשיו ${fileLength(line.itemCode)}): ${line.itemCode.trim()}` });
    } else if (issue === "chars") {
      out.push({ field: "itemCode", hard: true, text: `${at}במק״ט יש תווים שאין בחשבשבת: ${lostChars(line.itemCode).join(" ")}` });
    }
  }
  if (touched("description")) {
    // מעל 100: order-hash-checks (longName)
    const lost = lostChars(line.description);
    if (lost.length) out.push({ field: "description", hard: false, text: `${at}${lost.join(" ")} לא עובר לחשבשבת: ייכתב רווח` });
  }
  if (line.details !== undefined && touched("details")) {
    const note = detailsHashNote(line.details);
    if (note) out.push({ ...note, text: `${at}${note.text}` });
  }
  if (!opts.changed && line.qty > QTY_LINE_MAX) {
    out.push({ field: "qty", hard: false, text: `${at}כמות מעל ${n(QTY_LINE_MAX)}: בחשבשבת תפוצל ל־${Math.ceil(line.qty / QTY_LINE_MAX)} שורות` });
  }
  return out;
}

/**
 * "פרטים" של השורה (orders.lot) עוברים לעמודת "פרטים" בשורה בחשבשבת (IMOVEIN שורה 71), שם יש 20 תווים בלבד (the owner 14.12: "תיצור הגבלה כבר בשלב
 * הראשון של פתיחת ההזמנה"). soft: התעודה, הפקע והתחנות צריכים את הטקסט המלא (גם העודף מהתיאור ו"העבר את העודף לפרטים"), ובחשבשבת נשמר רק מה
 * שנכנס בגבול מילה (rules/hash-fit safeCut). המסך מראה במונה מה יישמר
 */
export function detailsHashNote(details: string): HashIssue | null {
  const len = fileLength(details);
  return len > IMOVEIN.lineDetails.len
    ? { field: "details", hard: false, text: `פרטים: בחשבשבת עד ${IMOVEIN.lineDetails.len} תווים (עכשיו ${len}) — יישמר: ${safeCut(details, IMOVEIN.lineDetails.len)}` }
    : null;
}

/**
 * "פרטים" לחשבשבת נקבעים כבר בפתיחת ההזמנה (the owner 16.12: "המערכת יכולה להגביל בזמן פתיחת ההזמנה את המגבלות של השידור"; P00017: "פרטי השורה
 * קוצר ל־20 תווים (היו 25)" בשליחה). "פרטים" של השורה (orders.lot) נשארים מלאים — התעודה, הפקע וההוראות לתחנות (draftStationNotes) צריכים
 * אותם — ולעמודת "פרטים" בחשבשבת (IMOVEIN שורה 71, 20 תווים) נשמר טקסט נפרד, עד 20, שהמשרד רואה ומתקן במסך (spec.hashDetails).
 * chosen — מה שהוקלד במסך; ריק (בוט, קליטה, חלון ישן) — החיתוך בגבול מילה, כמו שהיה נשלח. hard: מעל 20 או תו שאין בחשבשבת.
 * פרטים עד 20: אין מה לשמור ("" — נשלחים כמו שהם)
 */
export function hashDetailsChoice(details: string, chosen?: string | null): { text: string; issue: HashIssue | null } {
  const full = details.trim();
  const len = IMOVEIN.lineDetails.len;
  if (fileLength(full) <= len) return { text: "", issue: null };
  const typed = clean(chosen ?? "");
  if (!typed) return { text: safeCut(full, len), issue: null };
  const lost = lostChars(typed);
  if (lost.length) return { text: "", issue: { field: "details", hard: true, text: `פרטים לחשבשבת: יש תווים שאין בחשבשבת (${lost.join(" ")}) — מוחקים אותם` } };
  const typedLen = fileLength(typed);
  if (typedLen > len) return { text: "", issue: { field: "details", hard: true, text: `פרטים לחשבשבת: עד ${len} תווים (עכשיו ${typedLen}) — מקצרים` } };
  return { text: typed, issue: null };
}

/** טביעה קצרה של "פרטים" של השורה (FNV-1a): spec.hashDetailsOf. כך "פרטים" שהשתנו אחר כך לא נשלחים עם הטקסט הישן לחשבשבת */
export function detailsPrint(details: string): string {
  let h = 0x811c9dc5;
  for (const ch of details.trim()) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

/** מה שנשמר במפרט של השורה בפתיחה / בשינוי: ריק כשהפרטים נכנסים כמו שהם */
export function hashDetailsSpec(details: string, text: string): { hashDetails: string; hashDetailsOf: string } {
  return text ? { hashDetails: text, hashDetailsOf: detailsPrint(details) } : { hashDetails: "", hashDetailsOf: "" };
}

/** לעמודת "פרטים" בחשבשבת בשליחה: מה שנקבע בפתיחת ההזמנה, כל עוד "פרטים" של השורה לא השתנו מאז; אחרת הפרטים עצמם (hash-fit חותך ומעיר) */
export function hashLineDetails(lot: string, spec: { hashDetails?: string; hashDetailsOf?: string }): string {
  const full = lot.trim();
  return spec.hashDetails && spec.hashDetailsOf === detailsPrint(full) ? spec.hashDetails : full;
}

/**
 * אסמכתא 2 בחשבשבת: מספר בלבד, עד 9 ספרות (hashavshevet.ts hashOrderRef). מספר הזמנה של 10 ספרות (4500047465, M00477) — אסמכתא 2 נשארת
 * ריקה, והמספר המלא ב"הזמנת לקוח:". soft: זה המספר של הלקוח ואין לו קיצור — המסך אומר מראש מה יקרה, במקום הפתעה בשליחה
 */
export function orderRefNote(orderNo: string): HashIssue | null {
  const runs = orderNo.match(/\d+/g) ?? [];
  return runs.length === 1 && runs[0]!.length > REF_DIGITS
    ? { field: "orderNo", hard: false, text: `אסמכתא 2 בחשבשבת עד ${REF_DIGITS} ספרות: ${runs[0]} ארוך יותר, ולכן היא תישאר ריקה. המספר המלא יישמר ב"הזמנת לקוח:"` }
    : null;
}

/** מספר הזמנת הלקוח: עד 50 תווים ("הזמנת לקוח:" בחשבשבת, שורה 45). ארוך יותר — נחתך, וההזמנה לא נמצאת לפיו בדוחות */
export function orderNoIssue(orderNo: string): HashIssue | null {
  const len = fileLength(orderNo);
  return len > IMOVEIN.customerOrder.len
    ? { field: "orderNo", hard: true, text: `מספר הזמנת הלקוח עד ${IMOVEIN.customerOrder.len} תווים בחשבשבת (עכשיו ${len})` }
    : null;
}

/** פרטי לקוח כמו שהם נכנסים לחשבון בחשבשבת: הערה בלבד (נחתך בגבול מילה בשליחה) */
export function customerHashNotes(c: { name?: string; address?: string; city?: string; phone?: string; email?: string; contact?: string }): HashIssue[] {
  const fields: { key: keyof typeof c; field: HashIssueField; len: number; label: string }[] = [
    { key: "name", field: "customer", len: HESHIN.name.len, label: "שם" },
    { key: "address", field: "address", len: HESHIN.address.len, label: "כתובת" },
    { key: "city", field: "city", len: HESHIN.city.len, label: "עיר" },
    { key: "phone", field: "phone", len: HESHIN.phone.len, label: "טלפון" },
    { key: "email", field: "email", len: HESHIN.email.len, label: "דוא״ל" },
    { key: "contact", field: "contact", len: IMOVEIN.contact.len, label: "איש קשר" },
  ];
  const out: HashIssue[] = [];
  for (const f of fields) {
    const value = c[f.key];
    if (value === undefined) continue;
    const len = fileLength(value);
    if (len > f.len) out.push({ field: f.field, hard: false, text: `${f.label}: בחשבשבת עד ${f.len} תווים (עכשיו ${len}) — ייחתך בגבול מילה` });
  }
  return out;
}

export const firstHard = (issues: HashIssue[]) => issues.find((i) => i.hard)?.text ?? "";

/**
 * חיתוך בגבול מילה כמו שהקובץ סופר, בלי לשנות את הטקסט עצמו (safeCut מחזיר את הטקסט של הקובץ): keep — מה שנכנס בשדה, rest — השאר.
 * "העבר את העודף לפרטים" במסך, ומספר הזמנה שנבנה מההוראה (openPurchaseOrder, order-missing)
 */
export function splitAtLimit(value: string, len: number): { keep: string; rest: string } {
  const text = value.trim();
  if (fileLength(text) <= len) return { keep: text, rest: "" };
  let keep = "";
  for (const word of text.match(/\s*\S+/g) ?? []) {
    if (fileLength(keep + word) > len) break;
    keep += word;
  }
  if (!keep) {
    // מילה אחת ארוכה מהשדה: חותכים בתו
    for (const ch of text) {
      if (fileLength(keep + ch) > len) break;
      keep += ch;
    }
  }
  return { keep, rest: text.slice(keep.length).trim() };
}

/** המספר שההזמנה תקבל כשלא הוקלד מספר והיא לא הזמנת רכש: תחילת ההוראה, עד 50 תווים בגבול מילה ("הזמנת לקוח:" בחשבשבת) */
export const orderNoFromRef = (sourceRef: string) => splitAtLimit(sourceRef.replace(/\s+/g, " "), IMOVEIN.customerOrder.len).keep;
