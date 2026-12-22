/**
 * הזמנה ישראלית שנקראה מסריקה: כללים קבועים אחרי הקריאה (בלי AI על המספרים).
 *
 * • jobCodeFrom: המק״ט שבתוך הפרטים ("שם עבודה: מקט X"), לא עמודת שם המוצר.
 * • checkTotals: שורה = כמות × מחיר; סכום השורות = לפני מע״מ; מע״מ 18%; לתשלום = לפני מע״מ + מע״מ.
 *
 * לא עושה: לא נוגע בהזמנות מחו״ל (custr — po-layout.ts), לא מתרגם, ולא קובע לקוח (ח.פ. → company-lookup.ts).
 */
import type { PulledLine } from "./po-read";
import { IL_VAT_RATE, lineFactor, sameSum } from "./rules/po-totals";

export const IL_VAT = IL_VAT_RATE;

const CODE = "([A-Z0-9][A-Z0-9-]{2,}[A-Z0-9])";

/** "שם עבודה: מקט PK-DLLGBOX" — בכל סדר (בסריקה של טקסט מימין לשמאל הקוד יכול להופיע לפני המילה מקט) */
export function jobCodeFrom(details: string): string {
  for (const line of details.split(/\n/)) {
    if (!/שם\s*עבודה/.test(line) || !/מק["״'׳]?ט/.test(line)) continue;
    const code = line.match(new RegExp(`מק["״'׳]?ט\\s*:?\\s*${CODE}`))?.[1] ?? line.match(new RegExp(`${CODE}\\s*:?\\s*מק["״'׳]?ט`))?.[1] ?? line.match(new RegExp(CODE))?.[1];
    if (code) return code;
  }
  return "";
}

const n = (v: string | number | undefined) => {
  const s = String(v ?? "").replace(/[,\s₪]/g, "");
  // שדה ריק = לא נקרא, לא 0: אחרת מסמך בלי "לפני מע״מ" קיבל הערה "שונה מ־0.00"
  const x = s === "" ? NaN : Number(s);
  return Number.isFinite(x) ? x : NaN;
};
// אותו סף בכל בדיקות הסכומים: פער עד 0.5% אינו פער (rules/po-totals.ts)
const near = (a: number, b: number) => sameSum(a, b);
const money = (v: number) => v.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** בדיקת הסכומים מול המסמך. מחזיר הערות לבדיקה; ריק = הכל מתאים */
export function checkTotals(lines: (PulledLine & { lineTotal?: string })[], doc: { subtotal?: string; vat?: string; total?: string }): string[] {
  const notes: string[] = [];
  let sum = 0;
  lines.forEach((line, i) => {
    const qty = n(line.qty);
    const price = n(line.unitPrice);
    const total = n(line.lineTotal);
    // כמות באלפים / מחיר ל־1,000 שהקורא אמר על השורה: לפי זה, לא כמות × מחיר כמו שהם
    const own = qty * price * lineFactor(line);
    if (Number.isFinite(own)) sum += own;
    if (Number.isFinite(total) && Number.isFinite(own) && !near(own, total)) {
      notes.push(`שורה ${i + 1} (${line.itemCode}): ${line.qty} × ${line.unitPrice} = ${money(own)}, אבל במסמך ${money(total)}`);
    }
  });
  const subtotal = n(doc.subtotal);
  const vat = n(doc.vat);
  const total = n(doc.total);
  if (Number.isFinite(subtotal) && lines.length && !near(sum, subtotal)) notes.push(`סכום השורות ${money(sum)} שונה מ"לפני מע״מ" במסמך (${money(subtotal)})`);
  if (Number.isFinite(subtotal) && Number.isFinite(vat) && !near(subtotal * IL_VAT, vat)) notes.push(`מע״מ במסמך ${money(vat)} אינו 18% מ־${money(subtotal)} (${money(subtotal * IL_VAT)})`);
  if (Number.isFinite(subtotal) && Number.isFinite(vat) && Number.isFinite(total) && !near(subtotal + vat, total)) notes.push(`לתשלום במסמך ${money(total)} שונה מלפני מע״מ + מע״מ (${money(subtotal + vat)})`);
  return notes;
}
