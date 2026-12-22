/**
 * איחוד שורות הזמנה (בעלים 9.11, 10.11): לקוח שפורט פריט אחד לשורה לכל שלב ומחלק ביניהן את המחיר.
 * אצלנו זו שורה אחת ביחידות: סך השורות חלקי היחידות. האספקה ביחידות, והפעולות נשמרות ב"פרטים", שמודפס בתעודה.
 * מי שפותח את ההזמנה מחליט. המערכת רק מציעה.
 *
 * כאן רק החישוב (בלי מסד ובלי מסך): גם טופס פתיחת ההזמנה וגם שינוי הזמנה משתמשים בו.
 */
import { heNum } from "@/lib/mes/catalog";
import { ymdShown } from "@/lib/mes/rules/dates";
import { hashPrice } from "@/lib/mes/hashavshevet";
import { unitPriceOf } from "@/lib/mes/rules/unit-price";

export type MergeLine = { itemCode: string; description: string; details: string; qty: number; unitPrice: string; due: string };

const round2 = (n: number) => Math.round(n * 100) / 100;
const priceOf = (price: string) => Number(price.trim().replace(",", "."));

/** סכום השורה כמו בהזמנה של הלקוח: מעוגל לאגורה בכל שורה, כדי שהסך יהיה הסך שלו */
export function lineAmount(line: Pick<MergeLine, "qty" | "unitPrice">): number {
  const price = priceOf(line.unitPrice);
  if (!line.unitPrice.trim() || !Number.isFinite(price) || price < 0 || !(line.qty > 0)) return 0;
  return round2(line.qty * price);
}

export function mergeTotal(lines: Pick<MergeLine, "qty" | "unitPrice">[]): number {
  return round2(lines.reduce((sum, line) => sum + lineAmount(line), 0));
}

/** לחלק מהשורות יש מחיר ולחלק אין: הסך היה יוצא נמוך בשקט. בלי מחיר בכלל — מותר, כמו הזמנה בלי מחירים */
export function partlyPriced(lines: Pick<MergeLine, "qty" | "unitPrice">[]): boolean {
  const priced = lines.filter((line) => lineAmount(line) > 0).length;
  return priced > 0 && priced < lines.length;
}

/** המילים שבתחילת כל התיאורים (שם העבודה), ומה שנשאר בכל שורה (הפעולה) */
function commonStart(texts: string[]): { common: string; rests: string[] } {
  const words = texts.map((text) => text.trim().split(/\s+/).filter(Boolean));
  const shortest = Math.min(...words.map((w) => w.length));
  let n = 0;
  while (n < shortest && words.every((w) => w[n] === words[0]![n])) n += 1;
  return { common: words[0]!.slice(0, n).join(" "), rests: words.map((w) => (n ? w.slice(n).join(" ") : "")) };
}

const latest = (lines: MergeLine[]) => lines.map((line) => line.due).filter(Boolean).sort().at(-1) ?? "";

/** השורה שנשארת בשינוי הזמנה: בעלת התאריך המאוחר, כדי שתאריך האספקה לא ישתנה מחוץ לחלון התאריך */
export function keepIndex(lines: MergeLine[]): number {
  const due = latest(lines);
  return due ? lines.findIndex((line) => line.due === due) : 0;
}

/** מה שממלא את חלון האיחוד: מק״ט ראשון, שם העבודה, הפעולות, התאריך המאוחר, הסך */
export function mergedFields(lines: MergeLine[]): { itemCode: string; description: string; details: string; due: string; total: number } {
  const { common, rests } = commonStart(lines.map((line) => line.description));
  const ops = lines.map((line, i) => [rests[i], line.details.trim()].filter(Boolean).join(" ")).filter(Boolean);
  return {
    itemCode: lines.find((line) => line.itemCode.trim())?.itemCode.trim() ?? "",
    description: common || (lines.find((line) => line.description.trim())?.description.trim() ?? ""),
    details: [...new Set(ops)].join(" + "),
    due: latest(lines),
    total: mergeTotal(lines),
  };
}

/**
 * מחיר ליחידה של השורה המאוחדת: סך השורות חלקי היחידות, עד 6 ספרות אחרי הנקודה ובלי רעש חישוב (בעלים 18.11, D2;
 * rules/unit-price.ts). עד 18.11 נשמר בלי עיגול (1.066269592476489, 0.35000000000000003). הסך עצמו לא משתנה.
 */
export function mergedUnitPrice(total: number, units: number): string {
  return total > 0 && units > 0 ? unitPriceOf(total, units) : "";
}

/** שדה המחיר בחשבשבת הוא 10 תווים: מחיר ארוך יותר יוצא מעוגל בספרה האחרונה שנכנסת, בלי הנחה (hashavshevet.ts localSale). מה יופיע שם, וכמה הסכום זז */
export function hashRounding(total: number, units: number, unitPrice: string): { price: number; discount: number; sum: number; gap: number; rounded: boolean } {
  const exact = priceOf(unitPrice || "0");
  // hashavshevet.ts localSale (the owner 25.11): בתעודה בשקלים כל הספרות שהשדה מקבל, מעוגל רגיל בספרה האחרונה, בלי הנחה
  const price = hashPrice(exact);
  const discount = 0;
  const sum = round2(units * price * (1 - discount / 100));
  return { price, discount, sum, gap: round2(total - sum), rounded: price !== exact };
}

/** הפירוט המקורי של הלקוח, נשמר על השורה המאוחדת */
export function mergedFromText(lines: MergeLine[]): string {
  return lines
    .map((line) => {
      const what = [line.description.trim(), line.details.trim()].filter(Boolean).join(" · ");
      const price = line.unitPrice.trim() ? ` × ${line.unitPrice.trim()} = ${heNum(lineAmount(line))}` : "";
      // תמיד DD/MM/YYYY (לא לפי פורמט המפעל): הטקסט נשמר ונקרא בחזרה (mail/order-update.ts parseMergedFrom)
      return `${what} · ${heNum(line.qty)}${price}${line.due ? ` · ${ymdShown(line.due, "dd/mm/yyyy")}` : ""}`;
    })
    .join("\n");
}

/** ביומן השינויים */
export function mergeLogText(jobs: string[], keep: string, units: number, total: number): string {
  return `אוחדו שורות ${jobs.join(", ")} לשורה ${keep} · ${heNum(units)} יח׳${total > 0 ? ` · סך ${heNum(total)}` : ""}`;
}

/**
 * הצעה: אותו מק״ט ואותה כמות במחיר שונה (660080: אותו פריט, 2,757 גיליונות, ציפוי ב־0.77 ולכה ב־1.096).
 * אותו פריט באותו מחיר בכמה תאריכים הוא אספקות, ופריטים שונים הם פריטים: אלה לא מוצעים.
 */
export function suggestMergeGroups(lines: { itemCode: string; description: string; qty: number; unitPrice: string; aux?: boolean }[]): number[][] {
  const groups = new Map<string, number[]>();
  lines.forEach((line, i) => {
    const name = line.itemCode.trim() || line.description.trim();
    if (!name || line.aux || !(line.qty > 0) || !line.unitPrice.trim()) return;
    const key = `${name}\u0000${line.qty}`;
    groups.set(key, [...(groups.get(key) ?? []), i]);
  });
  return [...groups.values()].filter((group) => group.length > 1 && new Set(group.map((i) => priceOf(lines[i]!.unitPrice))).size > 1);
}
