/**
 * קרטונים בשלט של תחנה סופית (תחנה שמדפיסה תוויות מיכל — הדבקה / אריזה). החלטות המשתמש 14.10.2026:
 * • הסה״כ הוא הכמות האמיתית שדווחה במשטח; קרטון אחרון לא מלא — שורת שארית ("קרטון אחרון: 50").
 * • העובד יכול לתקן יח׳ בקרטון / מספר קרטונים לפני ההדפסה. לא מסתדר עם כמות המשטח — אזהרה; הכמות המדווחת לא משתנה.
 * לא עושה: לא ניגש למסד ולא משנה דיווח.
 */
export type CartonCount = {
  perCarton: number;
  cartons: number;
  /** הקרטון האחרון כשהוא לא מלא (0 = כולם מלאים) */
  last: number;
  /** הסה״כ שעל השלט */
  total: number;
  /** הקרטונים לא מסתדרים עם כמות המשטח — מה להגיד לעובד (ריק = תקין) */
  warning: string;
};

/**
 * הקרטונים בשלט (בעלים 25.10: "ל־450 יח׳ עדיף לרשום 4X100 - 1X50"): הקרטונים המלאים × יח׳ בקרטון, ואחריהם הקרטון האחרון.
 * כולם מלאים — "5×100"; קרטון אחד חלקי בלבד — "1×50". מוצג בכיוון משמאל לימין (bdi) — בשורה עברית "4×100" היה מתהפך
 */
export function cartonsSplit(c: Pick<CartonCount, "cartons" | "perCarton" | "last">): string {
  const n = (v: number) => v.toLocaleString("en-US");
  if (!c.last) return `${n(c.cartons)}×${n(c.perCarton)}`;
  return c.cartons > 1 ? `${n(c.cartons - 1)}×${n(c.perCarton)} - 1×${n(c.last)}` : `1×${n(c.last)}`;
}

/** מהכמות ויח׳ בקרטון: כמה קרטונים, וכמה בקרטון האחרון */
export function cartonsFor(qty: number, perCarton: number): CartonCount | null {
  const q = Math.max(0, Math.round(qty));
  const per = Math.round(perCarton);
  if (!(per > 0) || !(q > 0)) return null;
  const cartons = Math.ceil(q / per);
  const last = q - (cartons - 1) * per;
  return { perCarton: per, cartons, last: last === per ? 0 : last, total: q, warning: "" };
}

/**
 * הכמות בכל קרטון, לפי הסדר: הקרטונים המלאים ואחריהם האחרון — אותה חלוקה שהשלט מדפיס (cartonsFor), כדי שתוויות המיכל והשלט
 * לא יחלקו אחרת (the owner 8.12, 191728/1: השלט 24×250 + 1×130, התווית האחרונה 100)
 */
export function cartonQtys(qty: number, perCarton: number): number[] {
  const c = cartonsFor(qty, perCarton);
  if (!c) return [];
  return Array.from({ length: c.cartons }, (_, i) => (i === c.cartons - 1 && c.last ? c.last : c.perCarton));
}

/**
 * אחרי תיקון של העובד: אם הקרטונים מכסים בדיוק את המשטח (האחרון חלקי או מלא) — הסה״כ הוא כמות המשטח, עם השארית.
 * אחרת — הסה״כ הוא קרטונים × יח׳ בקרטון, ואזהרה שהוא לא תואם לכמות המשטח.
 */
export function cartonsEdited(qty: number, perCarton: number, cartons: number): CartonCount | null {
  const per = Math.round(perCarton);
  const n = Math.round(cartons);
  if (!(per > 0) || !(n > 0)) return null;
  const fit = cartonsFor(qty, per);
  if (fit && fit.cartons === n) return fit;
  const total = n * per;
  return {
    perCarton: per,
    cartons: n,
    last: 0,
    total,
    warning: `הסה״כ לפי הקרטונים (${total.toLocaleString("he-IL")}) לא תואם לכמות המשטח (${Math.round(qty).toLocaleString("he-IL")}). כמות המשטח לא משתנה — מתקנים אותה בדיווח`,
  };
}

/** יח׳ בקרטון מטקסט חופשי של האריזה ("100", "100 יח׳") — מספר, או 0 */
export function perCartonOf(raw: string | number | null | undefined): number {
  const n = Number(String(raw ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * אילו תוויות מיכל שייכות למשטח (בעלים 8.11, 191892): תוויות לא נרשמות על משטח, אז לפי הסדר — המשטח הראשון לקח את הראשונות,
 * כל משטח כמספר הקרטונים שלו. מיקום ברצף התוויות של הפקע, מ־1. null: אין יח׳ בקרטון, או שנגמרו התוויות לפני המשטח הזה.
 */
export function palletLabelRange(pallets: { id: string; qty: number; createdAt: string; boxedQty?: number | null }[], id: string, perCarton: number, labels: number): { from: number; to: number } | null {
  return palletLabelCover(pallets, id, perCarton, labels).range;
}

/**
 * התוויות של המשטח, ואם הן מכסות אותו. short: רק חלק מהמשטח יצא במיכלים עם תוויות (the owner 8.12, 191728/1/1: 21 תוויות "מתוך 21" על 5,100,
 * והמשטח אושר ל־6,130 = 25 קרטונים) — התוויות שהודפסו לא תואמות לשלט, אז אין טווח לשחזר: מדפיסים סט מתוקן לכל המשטח (palletBoxLabels),
 * באותה חלוקה של השלט. המספור של המשטחים שאחריו עדיין מתקדם במה שהמשטח הזה לקח.
 */
export function palletLabelCover(
  pallets: { id: string; qty: number; createdAt: string; boxedQty?: number | null }[],
  id: string,
  perCarton: number,
  labels: number,
): { range: { from: number; to: number } | null; short: boolean } {
  if (!(perCarton > 0)) return { range: null, short: false };
  let from = 1;
  for (const p of [...pallets].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
    // רק מה שהמשטח לקח ממיכלים עם תוויות. משטח שיצא בלי תוויות לא תופס מספרים (בעלים 17.11, 190397C). לא ידוע: כל המשטח, כמו קודם
    const labelled = p.boxedQty === null || p.boxedQty === undefined ? p.qty : Math.min(p.qty, p.boxedQty);
    const cartons = Math.ceil(Math.max(0, labelled) / perCarton);
    if (p.id === id) {
      if (labelled > 0 && labelled < p.qty) return { range: null, short: true };
      return { range: from > labels || !cartons ? null : { from, to: Math.min(labels, from + cartons - 1) }, short: false };
    }
    from += cartons;
  }
  return { range: null, short: false };
}

/**
 * יח׳ בקרטון של פקע לשלט, לתעודה ולסריקה (בעלים 7.12, 1003521 בהדבקה: השלט יצא "יח׳ בקרטון 400 · 13×400 · 1×150"
 * כשהוגדרו 450). תוויות המיכל האחרונות (boxPer) קובעות, אחרת מאפייני האריזה — חוץ מבקשת לקוח לפק״ע הזו בלבד
 * (pack.customerRequest, resolvePack): היא גוברת בכל מקום, גם על תוויות שהודפסו לפניה.
 */
export function jobPerCarton(boxPer: number | string | null | undefined, traits: string | Record<string, Record<string, unknown>> | null | undefined): number {
  let t: Record<string, Record<string, unknown> | undefined> = {};
  try {
    t = typeof traits === "string" ? (JSON.parse(traits || "{}") as typeof t) : (traits ?? {});
  } catch {
    t = {};
  }
  const pack = perCartonOf(String(t.pack?.perCarton ?? t.glue?.perCarton ?? ""));
  if (String(t.pack?.customerRequest ?? "").trim() && pack > 0) return pack;
  return Number(boxPer) > 0 ? Math.round(Number(boxPer)) : pack;
}
