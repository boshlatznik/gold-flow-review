/**
 * הזמנת רכש של לקוח א (660080): שורות הכמות והמחיר משכבת הטקסט של הקובץ.
 * הטקסט שבור: הכמות נחתכת ברווח ("2 757.00" = 2,757) וסדר המילים הפוך, ולכן הקורא הרגיל לא מבין אותו וה־AI עלול לקרוא 2 × 757.
 * כאן לוקחים רק את השורות. הלקוח והכותרת ממשיכים להגיע מה־AI.
 */
import type { PulledLine } from "@/lib/mes/po-read";
import { customerDieNote } from "@/lib/mes/rules/po-spec";

const ROW = /^\d{1,2}\d{6}-\d{4}#\d{2}(\d{2})\/(\d{2})\/(\d{2})([\d ,]+\.\d{2})[^\d\s]+([\d,]+\.\d{2}) (\d+\.\d{2,4}) \/ \S+ (.+?)\d+(?:\.\d+)? (\d{5,})\S*$/;
const reversed = (text: string) => text.trim().split(/\s+/).reverse().join(" ");
const amount = (text: string) => Number(text.replace(/[\s,]/g, ""));

const ROW_HEAD = /^(\d{1,2})(\d{6}-\d{4}#\d{2})\d{2}\/\d{2}\/\d{2}[\d ,]+\.\d{2}([^\d\s]+)/;

/**
 * תחילת כל שורת פריט, לפי הסדר של custaLines: מספר השורה, מספר הפריט של לקוח א, והיחידה.
 * בטקסט מספר השורה דבוק למספר הפריט ("1109527-2609#02" = שורה 1, פריט 109527-2609#02; "12109547-2609#12" = שורה 12):
 * מספר הפריט הוא תמיד 6 ספרות, מקף, 4 ספרות, # ושתי ספרות — מה שלפניו הוא מספר השורה.
 */
export function custaRowHeads(body: string): { lineNo: number; item: string; unit: string }[] {
  const out: { lineNo: number; item: string; unit: string }[] = [];
  for (const row of body.split("\n").map((r) => r.trim())) {
    if (!ROW.test(row)) continue;
    const m = ROW_HEAD.exec(row);
    out.push({ lineNo: Number(m?.[1] ?? 0), item: m?.[2] ?? "", unit: m?.[3] ?? "" });
  }
  return out;
}

/** null = לא הפורמט הזה, או ששורה לא מסתכמת: ממשיכים במה שה־AI קרא */
export function custaLines(body: string): PulledLine[] | null {
  if (!/custa/i.test(body)) return null;
  const rows = body.split("\n").map((row) => row.trim());
  const lines: PulledLine[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const m = ROW.exec(rows[i]!);
    if (!m) continue;
    const [, dd, mm, yy, qtyText, totalText, priceText, name, code] = m;
    const qty = amount(qtyText!);
    const price = amount(priceText!);
    if (!(qty > 0) || Math.abs(qty * price - amount(totalText!)) > 0.02) return null;
    // שורות ההמשך: מספר המבלט של הלקוח (לא מבלט שלנו), הפעולה, ואז פק"ע
    const ops: string[] = [];
    let theirDie = "";
    for (let j = i + 1; j < rows.length && !ROW.test(rows[j]!) && !/ע''פק/.test(rows[j]!); j += 1) {
      if (rows[j] && !/מבלט/.test(rows[j]!)) ops.push(reversed(rows[j]!));
      // "S080802-646X990-2 :מבלט 'מס" — נשמר כהערה במפרט השורה (rules/po-spec), לא כ־DOT
      else if (rows[j] && !theirDie) theirDie = /^([A-Za-z0-9][\w-]*\d[\w-]*)\s*:?\s*מבלט/.exec(rows[j]!)?.[1] ?? "";
    }
    lines.push({ itemCode: code!, barcode: "", description: reversed(name!), qty: String(qty), unitPrice: String(price), due: `20${yy}-${mm}-${dd}`, details: ops.join(" "), ...(theirDie ? { spec: { finishNote: customerDieNote(theirDie) } } : {}) });
  }
  return lines.length ? lines : null;
}
