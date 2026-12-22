/**
 * שורת מבלט בהזמנת לקוח (בעלים, 23.11.2026): מבלט / סכין / die בשורה של הזמנת לקוח הוא חומר עזר, לא ייצור. נפתח על מק״ט קבוע SH03,
 * מספר המבלט (או ההפניה) ב"פרטים", וסימון חומר עזר דולק — לא תופס מספר פקע ולא מגיע לפתיחה / לרצפה, ומחויב עם האספקה (api/aux-items).
 * דוגמה: לקוח לה, הזמנה 13/019801, שורה 2: "DOT167203 דגניה 8614028 מבלט" × 1 → SH03, פרטים = DOT167203, חומר עזר.
 *
 * גם כשהמק״ט שנקרא בשורת המבלט הוא המק״ט של המוצר (8614028 בשורה 2 וגם בשורת המוצר): שורת מבלט עוברת ל־SH03 תמיד (intake_rules §ו1, החלטת ה־CTO
 * על #99), והמק״ט המקורי נשאר ב"פרטים" ליד מספר המבלט. שורת המוצר, בלי המילה מבלט, נשארת מוצר.
 * ההצעות נשארות על SH02 (QUOTE_CHARGE_ITEM ב־rules/aux-item.ts); כאן רק קליטת הזמנה (finishPulled).
 * טהור: לא ניגש למסד.
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { diesInMail } from "@/lib/mes/rules/dies";

/** מק״ט שורת מבלט בהזמנת לקוח (הצעות: SH02) */
export const DIE_ORDER_ITEM = "SH03";

/** המילה מבלט / סכין / die כמילה עצמאית (עם אות שימוש אחת בעברית: "המבלט", "למבלט") — לא בתוך מילה אחרת */
const DIE_WORD = /(?<![א-תA-Za-z])[הלבוכש]?(?:מבלט(?:ים)?|סכין|סכינים|dies?(?:[\s-]?cut(?:ting)?)?)(?![א-תA-Za-z])/i;

/** מקסימום כמות לשורת מבלט: מבלט קונים אחד (או כמה), לא אלפי יחידות — שורת מוצר שבתיאורה "מבלט" לא נבלעת */
export const DIE_LINE_MAX_QTY = 5;

/** כמות השורה כמספר (פסיקים של אלפים נשמרים כמו בקריאה) */
function qtyOf(line: Pick<PulledLine, "qty">): number {
  const n = Number(String(line.qty ?? "").replace(/,/g, "").trim());
  return Number.isFinite(n) ? n : NaN;
}

/** מספר המבלט כפי שהוא כתוב בשורה ("DOT167203", "DGLW6583", "MY171593"), בלי רווח אחרי DOT; "" כשאין */
export function dieRefInLine(line: Pick<PulledLine, "itemCode" | "description" | "details">): string {
  const text = [line.itemCode, line.description, line.details].filter(Boolean).join(" ");
  const dot = /(?<![A-Za-z0-9])DOT\s*[-:]?\s*(\d{4,}[A-Za-z]?)/i.exec(text);
  if (dot) return `DOT${dot[1]!.toUpperCase()}`;
  const known = diesInMail(text, false)[0];
  return known ?? "";
}

/**
 * האם זו שורת מבלט: המילה מבלט / סכין / die בתיאור או במק״ט שנקרא (לא בפרטים ולא במפרט — שם היא תיאור של מוצר), וכמות של מבלט אחד עד חמישה.
 * שורה שכבר על SH03 נחשבת שורת מבלט תמיד (גם בלי המילה).
 */
export function isDieLine(line: Pick<PulledLine, "itemCode" | "description" | "qty">): boolean {
  if (String(line.itemCode ?? "").trim().toUpperCase() === DIE_ORDER_ITEM) return true;
  const text = [line.itemCode, line.description].filter(Boolean).join(" ");
  if (!DIE_WORD.test(text)) return false;
  const qty = qtyOf(line);
  return Number.isFinite(qty) && qty > 0 && qty <= DIE_LINE_MAX_QTY;
}

/** השורה כשורת מבלט: מק״ט SH03, מספר המבלט ובצדו המק״ט המקורי ב"פרטים", חומר עזר. התיאור והמחיר והכמות נשארים כמו שנקראו */
export function asDieLine<T extends PulledLine>(line: T): T {
  const ref = dieRefInLine(line);
  const code = String(line.itemCode ?? "").trim();
  // המק״ט שנקרא (בדרך כלל של המוצר) נשמר ליד מספר המבלט; לא כשהוא ריק, "—", SH03 או המבלט עצמו
  const original = code && code !== "—" && code.toUpperCase() !== DIE_ORDER_ITEM && code.toUpperCase() !== ref.toUpperCase() ? `מק״ט ${code}` : "";
  // מה שכבר כתוב ב"פרטים" נשאר אחרי המבלט והמק״ט, אלא אם הוא כבר מכיל את המבלט
  const written = String(line.details ?? "").trim();
  const refUp = ref.toUpperCase();
  const rest = written && !(refUp && written.toUpperCase().includes(refUp)) ? written : "";
  const details = [ref, original, rest].filter(Boolean).join(" · ");
  const { spec: _spec, ...kept } = line;
  void _spec;
  return { ...kept, itemCode: DIE_ORDER_ITEM, barcode: "", details, aux: true } as T;
}

/**
 * מעביר את שורות המבלט של ההזמנה ל־SH03 (בלי חריג לקוד של מוצר: ראו למעלה). מוסיף הערה אחת (layoutNotes) שאומרת אילו שורות הועברו,
 * כדי שהמאשר יראה ויוכל לבטל.
 */
export function withDieLines(order: PulledOrder): PulledOrder {
  const moved: string[] = [];
  const lines = order.lines.map((line, i) => {
    if (!isDieLine(line)) return line;
    if (String(line.itemCode ?? "").trim().toUpperCase() === DIE_ORDER_ITEM && line.aux) return line;
    const next = asDieLine(line);
    moved.push(`שורה ${i + 1}${next.details ? ` (${next.details})` : ""}`);
    return next;
  });
  if (!moved.length) return order;
  const note = `שורת מבלט הועברה למק״ט ${DIE_ORDER_ITEM} (חומר עזר, לא ייצור): ${moved.join(", ")}`;
  const notes = (order.layoutNotes ?? []).filter((n) => !n.startsWith("שורת מבלט הועברה"));
  return { ...order, lines, layoutNotes: [...notes, note] };
}
