/**
 * יומן השגיאות של Masofon2 (מסוף 2, "הגדרת יבוא נתונים אוטומטי"): אחרי כל הרצה נכתב `<שם הקובץ>.bat.err` בתיקיית השגיאות
 * (ErrDataPath, אצלנו C:\hash\rep\Err) ועותק עם חותמת זמן. הסוכן (hash-sync.ps1) שולח את הטקסט של הקובץ החדש ביותר עם הדיווח
 * ("errLog"), וכאן מפרשים אותו — כדי שבמסך ההזמנה ובמשימה יופיע הסיבה האמיתית ("Stock100 מטבע המסמך חייב להיות זהה למטבע המוביל"),
 * ולא רק "לא נמצאה בחשבשבת אחרי הקליטה".
 *
 * כפילות: בקובץ ההפעלה שלנו הפרמטר האחרון של -6 הוא DISQUALIFICATIONOFDUPLICATION=YES (פסילת מסמכים שיגרמו לכפילות; סוג + חשבון +
 * מספר + תאריך). הודעת הדחייה "מסמך זה כבר נקלט בעבר" אומרת שהמסמך כבר בחשבשבת — זו לא כשל: ההזמנה נשארת "נשלחה" והקריאה
 * התקופתית של חשבשבת מוצאת אותה ומאמתת. טהור: לא ניגש למסד.
 */
export type MasofonError = {
  /** חשבשבת דחתה כי המסמך כבר קיים */
  duplicate: boolean;
  /** מה שנשמר על ההזמנה: שורות השגיאה, בלי רווחים כפולים ובלי שורות ריקות */
  text: string;
};

const DUPLICATE = /כבר\s+נקלט(?:ה)?\s+בעבר|already\s+(?:been\s+)?(?:imported|entered)|duplicate/i;
/** שורת ההד של קובץ ההפעלה: הפקודה ש־Masofon2 קיבלה */
const ECHO = /^\[[^\]]*\.bat\]\s*-+>/i;
/** שורת זמן ונתיב קובץ, בלי שום הודעה אחרי הנקודתיים */
const EMPTY_STEP = /^\[\d{1,2}\/\d{1,2}\/\d{2,4} \d{1,2}:\d{2}(?::\d{2})?\]\s*\S+:$/;
const BIDI = /[‎‏‪-‮⁦-⁩]/g;

/** הטקסט הגולמי של קובץ ה־err (אחרי פענוח cp1255) → מה שמוצג. ריק או רווחים — "" */
export function masofonError(raw: string | null | undefined, max = 500): MasofonError {
  const lines = String(raw ?? "")
    .replace(BIDI, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const all = [...new Set(lines)];
  // שורות ההד של קובץ ההפעלה ("[...goldflow.bat] --->OT2016 -1 ...") ושורת זמן של שלב בלי הודעה ("[13/12/26 16:34:04] c:\...\heshin.dat:")
  // לא אומרות כלום, ותפסו את כל 500 התווים: ההודעה של שלב התעודות (-6) נחתכה (the owner 13.12, 26/P00014). ההודעות קודם; ההד רק כשאין הודעה
  const said = all.filter((l) => !ECHO.test(l) && !EMPTY_STEP.test(l));
  const text = (said.length ? said : all).join(" | ");
  return { duplicate: DUPLICATE.test(all.join(" | ")), text: text.length > max ? `${text.slice(0, max - 1)}…` : text };
}

/** הסיבה לכשל: מה שחשבשבת אמרה, ואם לא אמרה כלום — מה שידענו */
export function failureWhy(base: string, raw: string | null | undefined): string {
  const err = masofonError(raw);
  return err.text ? `${base} · יומן Masofon2: ${err.text}` : `${base} (ביומן Masofon2 אין שגיאה חדשה)`;
}

/**
 * מה Masofon2 אמרה על הקבצים עצמם (תיקון חירום 23.11, hotfix-2). שלוש הודעות מיומני ה־Err של השרת:
 *  - "Itemin.prm קובץ לא קיים" / "Heshin.prm קובץ לא קיים": Masofon2 לא מצאה את קובץ ה־PRM בנתיב שקיבלה (שלב -2 / -1) — תקלת התקנה, לא של התעודה
 *  - "מפתח פריט לא מופיע בבסיס הנתונים": התעודה מפנה לפריט שאין לו כרטיס (או שדה שזז ברשומה)
 *  - "פטור ממעמ חייב להיות 1 או 0 בלבד": שדה הפטור הגיע עם תו אחר (בדרך כלל רשומה שזזה)
 * שורה מוכרת אחת מספיקה. טהור — אותן תבניות בדיוק יש ב־hash-sync.ps1 (Get-ErrFindings), ומבחן מוודא שהן זהות.
 */
export const MASOFON_MISSING_FILE = /קובץ\s+לא\s+קיים/;
export const MASOFON_MISSING_ITEM = /מפתח\s+פריט\s+לא\s+מופיע/;
export const MASOFON_VAT_FLAG = /פטור\s+ממעמ/;

/** איזה צעד ב־goldflow.bat כתב את השורה: heshin (-1), itemin (-2), imovein (-6); other — השורה לא נושאת שם קובץ */
export type MasofonStep = "heshin" | "itemin" | "imovein" | "other";
export const stepOfLine = (line: string): MasofonStep => (/heshin/i.test(line) ? "heshin" : /itemin/i.test(line) ? "itemin" : /imovein/i.test(line) ? "imovein" : "other");

export type MasofonFindings = {
  /** שורות "קובץ לא קיים" (חסר PRM / DAT) */
  missingFile: string[];
  /** אותן שורות לפי הצעד שכתב אותן: צעד heshin ריק לא אומר שה־IMOVEIN נכשל */
  missingFileBy: Record<MasofonStep, string[]>;
  /** שורות "מפתח פריט לא מופיע" */
  missingItem: string[];
  /** שורות "פטור ממעמ" */
  vatFlag: string[];
};

export function masofonFindings(raw: string | null | undefined): MasofonFindings {
  const lines = String(raw ?? "")
    .replace(BIDI, "")
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const pick = (re: RegExp) => [...new Set(lines.filter((l) => re.test(l)))];
  const missingFile = pick(MASOFON_MISSING_FILE);
  const missingFileBy: Record<MasofonStep, string[]> = { heshin: [], itemin: [], imovein: [], other: [] };
  for (const l of missingFile) missingFileBy[stepOfLine(l)].push(l);
  return { missingFile, missingFileBy, missingItem: pick(MASOFON_MISSING_ITEM), vatFlag: pick(MASOFON_VAT_FLAG) };
}

/** היומן אומר שהקבצים עצמם לא הגיעו או לא נקראו (ולא "התעודה לא תקינה") */
export const missingPrm = (f: MasofonFindings): boolean => f.missingFile.length > 0;
