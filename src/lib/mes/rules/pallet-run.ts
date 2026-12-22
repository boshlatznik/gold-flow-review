/**
 * מדבקות לפי משטח (בעלים 6.11): "צריך לבחור את נתוני המשטח. כמות קרטונים בקומה - מספר קומות. המערכת תייצר שילוט למשטח לפי הכמות הכוללת.
 * במסך העובד ישתנה החלונית לכפתור יצירת משטח חדש - כל לחיצה תוציא את סט המדבקות הבא ואת שילוט המשטח".
 * משטח מלא = יח׳ בקרטון × קרטונים בקומה × קומות. הכמות הכוללת היא מה שיש בתחנה, לא מוקלדת.
 * ההתקדמות לא נשמרת בנפרד: היא נגזרת ממה שכבר יצא מהתחנה (משטחים ומדבקות), כך שכניסה הבאה לפקע ממשיכה מאותו מקום.
 */
import { perCartonOf } from "@/lib/mes/rules/carton-count";

export type PalletPlan = { perCarton: number; perLayer: number; layers: number; cartons: number; perPallet: number };

/** נתוני המשטח מנתוני האריזה של הפקע. חסר אחד מהם: null (החלון שואל) */
export function palletPlan(fields: Record<string, string | undefined> | undefined): PalletPlan | null {
  const perCarton = perCartonOf(fields?.perCarton);
  const perLayer = perCartonOf(fields?.perLayer);
  const layers = perCartonOf(fields?.layers);
  if (!perCarton || !perLayer || !layers) return null;
  return { perCarton, perLayer, layers, cartons: perLayer * layers, perPallet: perCarton * perLayer * layers };
}

/**
 * איפה עומדים: here — מה שיש בתחנה עכשיו; out — כמה משטחים כבר יצאו ממנה.
 * next / total: "משטח 2 מתוך 4". qty: מה שהלחיצה הבאה מוציאה (משטח מלא, או מה שנשאר). last: זה האחרון.
 */
export function palletStep(plan: PalletPlan, here: number, out: number) {
  const left = Math.max(0, Math.round(here));
  const qty = Math.min(plan.perPallet, left);
  return { next: out + 1, total: out + Math.ceil(left / plan.perPallet), qty, last: left > 0 && left <= plan.perPallet, empty: left === 0 };
}

/** מדבקות המשטח: from–to ממשיכים את המספור של הפקע בתחנה; קרטון אחרון לא מלא מקבל את מה שבו */
export function labelRange(labelsSoFar: number, qty: number, perCarton: number) {
  const cartons = perCarton > 0 ? Math.ceil(Math.max(0, qty) / perCarton) : 0;
  return { from: labelsSoFar + 1, to: labelsSoFar + cartons, cartons };
}

/** "מתוך N" על תוויות המיכל: מה שכבר הודפס בתחנה + המנה הזו + מה שעוד נשאר בתחנה בלי תווית. השרת (createBoxLabels) והתצוגה המקדימה — אותו חשבון */
export function seriesCount(prior: number, count: number, remain: number, perCarton: number) {
  return Math.max(0, prior) + Math.max(0, count) + (perCarton > 0 ? Math.ceil(Math.max(0, remain) / perCarton) : 0);
}

/**
 * התוויות של משטח בלחיצה אחת (the owner 8.12, 191728/1 בהדבקה: "המדבקה יצאה על 100 יח' במקום 130"): 5,100 הגיעו, המשטח אושר מעל ל־6,130,
 * אבל התוויות חושבו על מה שבתחנה — 21 תוויות "מתוך 21", האחרונה 100, והשלט 24×250 + 1×130. הכלל: התוויות הן של כמות המשטח (take —
 * אחרי אישור הדיווח־יתר, או התקרה אם העובד אמר לא), פחות מה שכבר קיבל תווית בתחנה. לא מקצצים למה שבתחנה.
 * take: כמות המשטח שתירשם; boxed: מה שכבר מתויג בתחנה; qty: היתרה בתחנה בלי תווית; labelsSoFar: תוויות שכבר הודפסו בתחנה.
 * qty (התוצאה): כמה יח׳ מקבלות תוויות עכשיו; of: "מתוך N" שיודפס על התוויות.
 */
export function palletLabels(input: { take: number; boxed: number; qty: number; labelsSoFar: number; perCarton: number }) {
  const take = Math.max(0, Math.round(input.take));
  const boxed = Math.max(0, Math.round(input.boxed));
  const qty = Math.max(0, take - boxed);
  const { from, to, cartons } = labelRange(input.labelsSoFar, qty, input.perCarton);
  // כמו בשרת: התוויות מורידות מהיתרה עד מה שיש בה; מה שמעליה הוא העודף שאושר
  const remain = Math.max(0, Math.round(input.qty) - qty);
  return { qty, cartons, from, to, of: seriesCount(input.labelsSoFar, cartons, remain, input.perCarton) };
}

/**
 * הכמות הסתיימה, ומה חסר (בעלים 6.11: "אם הסתיימה הכמות ולא הגיעה לכמות המוזמנת או מיוצרת - לשאול אם לדווח פחת").
 * arrived — מה שהגיע לתחנה, packed — מה שיצא ממנה במשטחים, left — מה שנשאר בה, ordered — ההזמנה.
 * scrap: מה שנשאר בתחנה ולא ייארז. belowOrder: כמה חסר מול ההזמנה (לידיעה).
 */
export function shortfall(input: { arrived: number; packed: number; left: number; ordered: number }) {
  const scrap = Math.max(0, Math.round(input.left));
  const belowOrder = input.ordered > 0 ? Math.max(0, input.ordered - input.packed) : 0;
  return { scrap, belowOrder, ask: scrap > 0 };
}
