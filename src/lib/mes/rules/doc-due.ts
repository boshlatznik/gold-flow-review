/**
 * תאריך האספקה שכתוב במסמך ההזמנה, מחוץ לטבלת הפריטים (בעלים 18.11.2026, אחר הצהריים: "תאריך האספקה מהמסמך ('ת. אספקה'),
 * לא פתיחה + 28" — לקוח ג 26/00082: במסמך 18/11, נכנס 13/12; לקוח ד 26/00105: במסמך 08/12, נכנס 16/12. שני התאריכים שנכנסו
 * הם בדיוק יום הפתיחה + 20 ימי עבודה).
 *
 * הקורא מהטקסט הכיר רק "תאריך אספקה 18/11/26" (בלי נקודתיים) ו"18/11/26 ת. אספקה" (התאריך לפני התווית). כל כתיב אחר —
 * "ת. אספקה: 18/11/26", "ת.אספקה 18/11/2026", "תאריך אספקה מבוקש: 18.11.26", "מועד אספקה", "תא' אספקה", Delivery date — לא נקרא,
 * וה־AI לא נשאל על תאריך של ההזמנה כולה (רק על תאריך של שורה). הזמנה שהתאריך שלה בראש המסמך נשארה בלי תאריך וקיבלה ברירת מחדל.
 *
 * • התווית והתאריך באותה שורה, בשני הסדרים (שכבת טקסט מימין לשמאל הופכת את הסדר).
 * • בלי שנה ("18/11"): השנה של תאריך ההזמנה; תאריך שיוצא לפני ההזמנה — השנה הבאה.
 * • תאריך שלפני תאריך ההזמנה אינו תאריך אספקה (לקוח א מדפיסה "תא' אספקה 31/12/25" בכל הזמנה) — מדלגים עליו.
 * • "כתובת אספקה" / "מקום אספקה" אינם תווית של תאריך.
 *
 * טהור: לא ניגש למסד.
 */
const BIDI = /[‎‏‪-‮⁦-⁩]/g;
const DATE = String.raw`(?<![\d./-])(\d{1,2})\s?[./-]\s?(\d{1,2})(?:\s?[./-]\s?(\d{4}|\d{2}))?(?![\d/]|\.\d)`;
const WORD = String.raw`(?:מבוקש(?:ת)?|רצוי(?:ה)?|נדרש(?:ת)?|צפוי(?:ה)?|משוער(?:ת)?|מתוכנן|סופי)`;
const LABEL_HE = String.raw`(?<![א-ת])(?:ת(?:אריך|א['׳]|['׳.])?[ \t]*\.?[ \t]*ה?אספקה|מועד[ \t]+ה?אספקה|לאספקה[ \t]+(?:עד|ב(?:תאריך)?)|אספקה[ \t]+עד(?:[ \t]+ה?תאריך)?)`;
const LABEL_EN = String.raw`(?<![a-z])(?:(?:requested[ \t]+|required[ \t]+)?delivery[ \t]*date|date[ \t]+required|required[ \t]+date|due[ \t]*date|deliver[ \t]+by|delivery[ \t]+by)(?![a-z])`;
const SEP = String.raw`[ \t]*[:：.\-–]?[ \t]*`;
/** התווית, ואחריה התאריך באותה שורה */
const LABEL_FIRST = new RegExp(String.raw`(?:${LABEL_HE}|${LABEL_EN})(?:[ \t]+${WORD})?${SEP}${DATE}`, "gi");
/** התאריך, ואחריו התווית באותה שורה (שכבת טקסט הפוכה): "18/11/26 :ת. אספקה", "18/11/26 אספקה .ת" */
const DATE_FIRST = new RegExp(String.raw`${DATE}${SEP}(?:${WORD}[ \t]+)?(?:${LABEL_HE}|${LABEL_EN}|(?<![א-ת])אספקה[ \t]*\.?[ \t]*(?:ת['׳.]?|תאריך|מועד)(?![א-ת]))`, "gi");

const pad = (n: number) => String(n).padStart(2, "0");

/** תאריך אמיתי בלוח → YYYY-MM-DD. בלי שנה: לפי תאריך ההזמנה */
function ymd(day: string, month: string, year: string | undefined, anchor: string): string {
  const d = Number(day);
  const m = Number(month);
  if (!(d >= 1 && d <= 31 && m >= 1 && m <= 12)) return "";
  const real = (y: number) => {
    const date = new Date(y, m - 1, d);
    return date.getFullYear() === y && date.getMonth() === m - 1 && date.getDate() === d ? `${y}-${pad(m)}-${pad(d)}` : "";
  };
  if (year) return real(year.length === 2 ? 2000 + Number(year) : Number(year));
  if (!anchor) return "";
  const y = Number(anchor.slice(0, 4));
  const same = real(y);
  // עד חודשיים לפני העוגן — אותה שנה (מייל שנקרא כמה ימים אחרי); מוקדם מזה — השנה הבאה ("05/01" בהזמנה של דצמבר)
  const floor = new Date(Number(anchor.slice(0, 4)), Number(anchor.slice(5, 7)) - 1, Number(anchor.slice(8, 10)) - 60);
  const floorYmd = `${floor.getFullYear()}-${pad(floor.getMonth() + 1)}-${pad(floor.getDate())}`;
  return same && same >= floorYmd ? same : real(y + 1);
}

const isYmd = (value: string | null | undefined) => {
  const day = String(value ?? "").trim().slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : "";
};

/**
 * תאריך האספקה של ההזמנה כולה, מהתווית שבמסמך (או בגוף המייל). "" — אין תווית כזו עם תאריך.
 * openedOn — תאריך ההזמנה (YYYY-MM-DD) כשהוא ידוע: תאריך שלפניו אינו תאריך אספקה. today — לשנה של תאריך בלי שנה כשאין תאריך הזמנה.
 */
export function deliveryDateInText(text: string | null | undefined, openedOn = "", today = ""): string {
  const opened = isYmd(openedOn);
  const anchor = opened || isYmd(today);
  for (const raw of String(text ?? "").split(/\r?\n/)) {
    const row = raw.replace(BIDI, "");
    if (!/אספקה|deliver|due\s*date|required/i.test(row)) continue;
    for (const pattern of [LABEL_FIRST, DATE_FIRST]) {
      for (const m of row.matchAll(pattern)) {
        const date = ymd(m[1]!, m[2]!, m[3], anchor);
        if (!date) continue;
        // לפני תאריך ההזמנה: מילוי של התוכנה, לא תאריך אספקה
        if (opened && date < opened) continue;
        return date;
      }
    }
  }
  return "";
}
