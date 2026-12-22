/**
 * לפני השליחה לחשבשבת: מתקנים מה שאפשר לתקן, ואומרים מה תוקן (CTO 24.11.2026, תוכנית A; ברירת המחדל שאושרה: "fix what can be fixed and add a
 * remark. Hold a note only when there is truly no way to send it"). מה שנשאר אחרי זה ואי אפשר לשלוח — hash-guard עוצר (hard), עם הסיבה.
 *
 * מה מתוקן, ובכל אחד הערה (FIXED_PREFIX) שנשמרת על התעודה, ביומן שלה ובמסך:
 *  • טקסט ארוך מהשדה: נחתך בגבול מילה, תו = בית (rules/hash-limits safeCut). תיאור הפריט ושם כרטיס פריט חדש — לא כאן: הקובץ כותב את
 *    100 התווים הראשונים, ו־hash-guard מזהיר (NAME_CUT; CTO 25.11, M00171/172/188).
 *  • תו שאין לו בית ב־Windows-1255 (אימוג'י, סינית): רווח בקובץ. סימנים שלא נראים ותווי בקרה: מוסרים.
 *  • כמות מעל 999,999 בשורה: מתפצלת לכמה שורות של אותו פריט, מחיר ופקע (השדה 6.3 היה חותך אותה לספרות הראשונות).
 *  • שורה שנמסרה 0 (מסירה חלקית): לא נשלחת (כמות 0 נדחית בקליטה).
 *  • אסמכתא 2 של מספר ארוך מ־9 ספרות: 0, והמספר המלא ב"הזמנת לקוח:" (hashOrderRef).
 *  • כרטיס חשבון חדש (HESHIN): שם / כתובת / עיר / טלפון / דוא״ל ארוכים נחתכים; עוסק מורשה רק למספר זהות ישראלי; ת.ז./ח.פ. מעל 11 ספרות — ריק.
 * טהור: בלי מסד. idempotent — שורה שתוקנה לא מתוקנת שוב ולא מקבלת הערה שנייה.
 */
import type { HashLine } from "@/lib/mes/hashavshevet";
import type { HashAccountCard } from "@/lib/mes/hash-cards";
import { validIsraeliId } from "./customer-intake";
import { clean, FIXED_PREFIX, fileLength, fileText, HESHIN, IMOVEIN, ITEMIN, lostChars, QTY_LINE_MAX, REF_DIGITS, safeCut, stripInvisible, type HashField } from "./hash-limits";

export { FIXED_PREFIX } from "./hash-limits";

type TextKey = "customerName" | "address" | "city" | "phone" | "email" | "contact" | "details" | "itemName" | "altKey" | "lineDetails" | "customerOrder";

/**
 * שדות הטקסט של שורה ב־IMOVEIN. perLine: ההערה אומרת על איזה פריט (תיאור, מבלט, הזמנת לקוח); השאר אחד לכל התעודה.
 * noCut: לא נחתך כאן. תיאור הפריט (שורה 28) נכתב בקובץ ב־100 התווים הראשונים בדיוק (fit), עם האזהרה של hash-guard (NAME_CUT) — CTO 25.11
 * (M00171/172/188), אחרי תוכנית A; זה גם הנוסח שפתיחת ההזמנה מראה כ"מה שיישמר" (order-hash-checks longItemName). חיתוך בגבול מילה כאן
 * היה כותב בחשבשבת נוסח אחר
 */
const LINE_TEXT: { key: TextKey; field: HashField; label: string; perLine: boolean; noCut?: boolean }[] = [
  { key: "customerName", field: IMOVEIN.customerName, label: "שם הלקוח", perLine: false },
  { key: "address", field: IMOVEIN.address, label: "כתובת", perLine: false },
  { key: "city", field: IMOVEIN.city, label: "עיר", perLine: false },
  { key: "phone", field: IMOVEIN.phone, label: "טלפון", perLine: false },
  { key: "email", field: IMOVEIN.email, label: "דוא״ל", perLine: false },
  { key: "contact", field: IMOVEIN.contact, label: "איש קשר", perLine: false },
  { key: "details", field: IMOVEIN.details, label: "פרטי המסמך", perLine: false },
  { key: "itemName", field: IMOVEIN.itemName, label: "תיאור הפריט", perLine: true, noCut: true },
  { key: "altKey", field: IMOVEIN.altKey, label: "מספר המבלט", perLine: true },
  // "פרטים" של השורה (שורה 71, עד 20): נחתך בגבול מילה עם הערה. מספר הפקע כבר לא נכתב בשורה (שורה 51, the owner 25.11)
  { key: "lineDetails", field: IMOVEIN.lineDetails, label: "פרטי השורה", perLine: true },
  { key: "customerOrder", field: IMOVEIN.customerOrder, label: "הזמנת הלקוח", perLine: true },
];

const n = (value: number) => value.toLocaleString("en-US");
const itemOf = (line: Pick<HashLine, "itemCode" | "jobNo">) => [stripInvisible(line.itemCode).trim(), line.jobNo ? `פקע ${line.jobNo}` : ""].filter(Boolean).join(", ");

/** טקסט לשדה: בלי סימנים נסתרים, תווים שאין בקובץ = רווח (עם הערה), ארוך = נחתך בגבול מילה (עם הערה), חוץ משדה noCut */
function fitText(value: string, field: HashField, label: string, say: (text: string) => void, noCut = false): string {
  const visible = stripInvisible(value);
  const lost = lostChars(visible);
  if (lost.length) say(`${label}: ${lost.join(" ")} לא עובר לחשבשבת, נכתב רווח`);
  const len = fileLength(visible);
  if (noCut || len <= field.len) return visible;
  say(`${label} קוצר ל־${field.len} תווים (היו ${len})`);
  return safeCut(visible, field.len);
}

/** כמה מהתיאור נשאר לפחות כשפירוט המשטחים ארוך (שם השורה בלי שם הפריט לא אומר בחשבונית מה נשלח) */
export const MIN_NAME_BEFORE_PALLETS = 30;

/**
 * שם השורה בקובץ של תעודת יצוא (שורה 28, "שם פריט" בתנועה, 100 תווים): תיאור הפריט, רווח, ופירוט המשטחים כמו שמודפס ב־Packing List (the owner 8.12:
 * "אני צריך שהיא תכנס לחשבונית, כמו invoice 10353 בשורת ה item name"; החשבונית מעתיקה את שם השורה מהתעודה, כמו בחשבונית 10343).
 *   • נכנס כולו: כמו שהוא, בלי הערה.
 *   • ארוך מהשדה: פירוט המשטחים נשאר שלם והתיאור נחתך בגבול מילה, עם הערה.
 *   • הפירוט עצמו ארוך (משטחים רבים): נשארים לפחות MIN_NAME_BEFORE_PALLETS תווים מהתיאור, והפירוט נחתך בגבול משטח (", "), עם הערה.
 * אף פעם לא יותר מרוחב השדה, כך שהקובץ לא חותך באמצע (ו־NAME_CUT של hash-guard לא נדלק). בלי פירוט: התיאור כמו שהוא, בלי שינוי
 */
export function nameWithPallets(description: string, pallets: string): { name: string; remark: string } {
  const len = IMOVEIN.itemName.len;
  const tail = fileText(pallets);
  if (!tail) return { name: description, remark: "" };
  // התיאור נשאר בתווים שלו (prepareNote עוד אומר על תו שלא עובר לקובץ); נמדד כמו שהוא בקובץ, תו = בית
  const head = clean(description);
  const full = head ? `${head} ${tail}` : tail;
  if (fileLength(full) <= len) return { name: full, remark: "" };
  let kept = tail;
  const room = len - 1 - Math.min(MIN_NAME_BEFORE_PALLETS, fileLength(head));
  if (kept.length > room) {
    kept = "";
    for (const part of tail.split(", ")) {
      const next = kept ? `${kept}, ${part}` : part;
      if (next.length > room) break;
      kept = next;
    }
    if (!kept) kept = safeCut(tail, room);
  }
  // בגבול מילה, בלי פסיק או מקף תלויים בסוף התיאור שנחתך
  const cut = head ? safeCut(head, len - 1 - kept.length).replace(/[\s,;:\-–]+$/, "") : "";
  const name = cut ? `${cut} ${kept}` : kept;
  const remark =
    kept === tail
      ? `שם השורה (${len} תווים): תיאור הפריט קוצר ל־${cut.length} תווים כדי שפירוט המשטחים ייכנס שלם`
      : `שם השורה (${len} תווים): פירוט המשטחים לא נכנס כולו, נשלח "${kept}" מתוך "${tail}"`;
  return { name, remark };
}

export type PreparedNote = { lines: HashLine[]; fixed: string[] };

/** השורות של תעודה אחת כמו שהן נכנסות לקובץ, ומה תוקן בהן */
export function prepareNote(input: HashLine[]): PreparedNote {
  const fixed: string[] = [];
  const say = (text: string) => {
    const full = `${FIXED_PREFIX}${text}`;
    if (!fixed.includes(full)) fixed.push(full);
  };
  const out: HashLine[] = [];
  for (const raw of input) {
    for (const remark of raw.remarks ?? []) say(remark);
    // מסירה חלקית שנמסרה ממנה 0: כמות 0 נדחית בקליטה, ואין מה לחייב עליה
    if (raw.deliveredZero) {
      say(`שורה ${itemOf(raw)} לא נשלחה: נמסרה כמות 0`);
      continue;
    }
    const line: HashLine = { ...raw, remarks: undefined, deliveredZero: undefined };
    // מפתחות: בלי סימנים נסתרים (בתוך מק״ט הם פריט אחר). שאר הבעיות במפתח — hash-guard (אסור לחתוך מפתח)
    const code = stripInvisible(raw.itemCode).trim();
    if (code !== raw.itemCode.trim()) say(`מק״ט ${code}: הוסרו סימנים נסתרים`);
    line.itemCode = code;
    line.customerKey = stripInvisible(raw.customerKey).trim();
    for (const f of LINE_TEXT) {
      line[f.key] = fitText(String(raw[f.key] ?? ""), f.field, f.perLine ? `${f.label} (${itemOf(line)})` : f.label, say, f.noCut);
    }
    // שם לכרטיס פריט חדש (חומר עזר): כמו התיאור — ב־ITEMIN ובכרטיס האוטומטי נכתבים 100 התווים הראשונים (CTO 25.11), לא נחתך כאן
    if (raw.cardName) line.cardName = fitText(raw.cardName, ITEMIN.name, `שם כרטיס הפריט (${itemOf(line)})`, say, true);
    // אסמכתא 2: מספר ארוך מ־9 ספרות נשלח 0 (hashOrderRef), והמספר המלא נשאר ב"הזמנת לקוח:"
    const runs = line.customerOrder.match(/\d+/g) ?? [];
    if (runs.length === 1 && runs[0]!.length > REF_DIGITS) {
      line.orderRef = 0;
      say(`אסמכתא 2 נשלחה ריקה: מספר ההזמנה ${runs[0]} ארוך מ־${REF_DIGITS} ספרות (המספר המלא ב"הזמנת לקוח:")`);
    }
    // כמות מעל 999,999: כמה שורות של אותו פריט, אותו מחיר ואותה פקע. הסכום בחשבשבת = הכמות כולה
    if (Number.isInteger(line.qty) && line.qty > QTY_LINE_MAX) {
      const parts: number[] = [];
      for (let left = line.qty; left > 0; left -= QTY_LINE_MAX) parts.push(Math.min(left, QTY_LINE_MAX));
      say(`שורה ${itemOf(line)}: כמות ${n(line.qty)} פוצלה ל־${parts.length} שורות (עד ${n(QTY_LINE_MAX)} בשורה בחשבשבת)`);
      for (const qty of parts) out.push({ ...line, qty });
      continue;
    }
    out.push(line);
  }
  // מספרי השורות לפי הסדר במסמך, אחרי פיצול / השמטה
  return { lines: out.map((line, i) => ({ ...line, lineNo: i + 1 })), fixed };
}

const ACCOUNT_TEXT: { key: "name" | "address" | "city" | "phone" | "email"; field: HashField; label: string }[] = [
  { key: "name", field: HESHIN.name, label: "שם החשבון" },
  { key: "address", field: HESHIN.address, label: "כתובת בכרטיס החשבון" },
  { key: "city", field: HESHIN.city, label: "עיר בכרטיס החשבון" },
  { key: "phone", field: HESHIN.phone, label: "טלפון בכרטיס החשבון" },
  { key: "email", field: HESHIN.email, label: "דוא״ל בכרטיס החשבון" },
];

/** כרטיס חשבון חדש (HESHIN) כמו שהוא נכנס לקובץ, ומה תוקן בו. הסוכן פותח אותו לפני התעודה (accountsFirst) */
export function prepareAccount(card: HashAccountCard): { card: HashAccountCard; fixed: string[] } {
  const fixed: string[] = [];
  const say = (text: string) => {
    const full = `${FIXED_PREFIX}${text}`;
    if (!fixed.includes(full)) fixed.push(full);
  };
  const out: HashAccountCard = { ...card, key: stripInvisible(card.key).trim() };
  for (const f of ACCOUNT_TEXT) out[f.key] = fitText(String(card[f.key] ?? ""), f.field, f.label, say);
  const tax = card.taxId.replace(/\D/g, "");
  if (tax.length > HESHIN.taxId.len) say(`ת.ז./ח.פ. לא נשלח לכרטיס החשבון: ${tax} ארוך מ־${HESHIN.taxId.len} ספרות`);
  else if (tax.length === HESHIN.vatNo.len && !validIsraeliId(tax)) say(`עוסק מורשה לא נשלח לכרטיס החשבון: ${tax} אינו מספר זהות ישראלי (ספרת ביקורת); הוא נשאר בשדה ת.ז./ח.פ.`);
  return { card: out, fixed };
}
