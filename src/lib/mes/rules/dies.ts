/**
 * מחסן מבלטים — כללים בלי מסד.
 * DOT = המבלט הפיזי בשטאנץ. אותו מבלט חותך הרבה עבודות לאותה צורה (אותו חומר גלם, הדפסה יכולה להשתנות),
 * ולכן הוא לא מק״ט ולא לקוח. אותו מספר מהמערכת הישנה ומהחדשה = מבלט אחד.
 */

import { israelYmd } from "@/lib/mes/rules/dates";

export type DieStatus = "stock" | "machine" | "ordered" | "repair" | "scrapped";
export const DIE_STATUS: Record<DieStatus, string> = {
  stock: "במלאי",
  machine: "במכונה",
  ordered: "הוזמן",
  repair: "ממתין לתיקון",
  scrapped: "נזרק",
};
export const DIE_STATUSES = Object.keys(DIE_STATUS) as DieStatus[];
export const isDieStatus = (v: unknown): v is DieStatus => typeof v === "string" && v in DIE_STATUS;

/** מבלט שאפשר לחתוך בו עכשיו */
export const dieUsable = (status: string | null | undefined) => status === "stock" || status === "machine";

/** רשימת הזריקה: חודשים בלי שימוש (עד 5 שנים). ברירת מחדל 18 */
export const SCRAP_PERIODS = [6, 12, 18, 24, 36, 48, 60] as const;
export const DEFAULT_SCRAP_MONTHS = 18;

/** סף גיליונות לבדיקה / חידוש סכינים (לא לזריקה) */
export const DEFAULT_SHEET_LIMIT = 500_000;

/**
 * המפתח של מבלט: אותיות גדולות, בלי רווחים וגרשיים, ובלי "DOT" בתחילת מספר —
 * "Dot163005", "DOT163005" ו־"dot 163005" הם אותו מבלט. "MY135788B" נשאר כמו שהוא.
 */
export function dotKey(dot: string | null | undefined): string {
  const s = (dot ?? "").toUpperCase().replace(/[\s"'׳״`]/g, "").replace(/^DOT[:\-.]?(?=\d)/, "");
  // כתיבים שונים של אותו מבלט (מהקובץ ומהמערכת הישנה): "57-646" = "57646", "0570" = "570", "DOT137159*" = "137159",
  // "140127גש" / "126504 מבלט קיים קטן" = המספר בלבד. מספר שמתחיל בעברית ("צט171986") נשאר כמו שהוא.
  // מבנה זהה ב־SQL: mes_dot_key במיגרציה 0065
  const head = /^[A-Z0-9][A-Z0-9*.\-/]*/.exec(s)?.[0] ?? "";
  if (!/\d/.test(head)) return s;
  return head.replace(/[-*.]/g, "").replace(/^0+(?=\d)/, "");
}

/**
 * ה־DOT בלי "DOT" בהתחלה, לתצוגה אחרי המילה DOT: "DOT132573" / "DOT 132573" / "dot:132573" ← "132573".
 * הערך השמור לא משתנה (כמו שהוקלד / יובא) — רק התצוגה, כדי שלא ייכתב "DOT DOT132573".
 */
export function bareDot(dot: string | null | undefined): string {
  const s = String(dot ?? "").trim();
  return s.replace(/^DOT(?:[\s:.\-_]+|(?=\d))/i, "").trim() || s;
}

/**
 * אותו מבלט בכתיב אחר: קידומת אותיות לפני מספר של 5 ספרות ומעלה — "MY171593" בפקעות ו"171593" בקובץ המבלטים.
 * מחזיר את המספר שמשותף (או "" כשאין). מספר קצר (570) לא נחשב — יותר מדי התאמות מקריות.
 */
export function dieDigits(key: string): string {
  const m = /^[A-Z]{0,4}(\d{5,})$/.exec(key);
  if (m) return m[1]!;
  // מבלט (Mavlet): אות + 4 ספרות, ואותיות לפניה — W9206 = LW9206 = DGLW9206, X2542 = DGLX2542 (משתמש, 15.10.2026:
  // מייל עם W9206 פתח "מבלט חדש" למבלט שבמלאי כ־lw9206). האות שלפני הספרות היא חלק מהמספר (W9206 ≠ X9206)
  const v = /^[A-Z]{0,4}([A-Z]\d{4})$/.exec(key);
  return v ? v[1]! : "";
}
export function sameDie(a: string, b: string): boolean {
  if (a === b) return true;
  const d = dieDigits(a);
  return Boolean(d) && d === dieDigits(b);
}

/** "DOT 132573" — פעם אחת, גם כשהערך עצמו כבר מתחיל ב־DOT */
/**
 * המבלט לתצוגה. "DOT" רק למספר של ספק כו (ספרות בלבד: DOT 167203). מבלט שמתחיל באות — כמו שהוא,
 * בלי DOT (משתמש, 15.10.2026: W9206, X3260 של מבלט, DGLX2542, MY135788).
 */
export function dotText(dot: string | null | undefined): string {
  const bare = bareDot(dot);
  if (!bare) return "DOT —";
  return /^[A-Za-z]/.test(bare) ? bare : `DOT ${bare}`;
}

/** התאריך המאוחר מבין שניים (YYYY-MM-DD או ISO), או "" */
export function laterDate(a: string | null | undefined, b: string | null | undefined): string {
  const x = (a ?? "").slice(0, 10);
  const y = (b ?? "").slice(0, 10);
  if (!x) return y;
  if (!y) return x;
  return x >= y ? x : y;
}

/** התאריך שלפניו מבלט בלי שימוש נכנס לרשימת הזריקה */
export function scrapCutoff(months: number, today: Date = new Date()): string {
  const [y, m, d] = israelYmd(today).split("-").map(Number) as [number, number, number];
  const back = new Date(Date.UTC(y, m - 1 - months, d, 12));
  return israelYmd(back);
}

/**
 * מועמד לזריקה: לא נזרק כבר, לא במכונה, לא הוזמן, ושימוש אחרון לפני הסף.
 * מבלט בלי היסטוריה מהישנה לא נזרק לבד — הוא לא נכנס לרשימה (מסומן "אין היסטוריה" ברשימה הראשית).
 */
export function scrapCandidate(d: { status: string; lastUsed: string; noHistory: boolean; planned?: string }, months: number, today?: Date): boolean {
  if (d.status === "scrapped" || d.status === "machine" || d.status === "ordered") return false;
  // מיועד לזריקה — ברשימה בכל תקופה, עד שנזרק או שהייעוד בוטל
  if (d.planned) return true;
  if (d.noHistory) return false;
  return Boolean(d.lastUsed) && d.lastUsed < scrapCutoff(months, today);
}

/**
 * ברשימת הזריקה: מועמדים, וגם מבלטים שכבר נזרקו באותה תקופה — הם לא נגרעים מהרשימה, אלא מסומנים "נזרק".
 */
export function scrapListed(d: { status: string; lastUsed: string; noHistory: boolean; planned?: string }, months: number, today?: Date): boolean {
  if (d.status === "scrapped") return Boolean(d.lastUsed) && d.lastUsed < scrapCutoff(months, today);
  return scrapCandidate(d, months, today);
}

/** גיליונות שנחתכו בשטאנץ מכמות הדיווח: גיליונות כמו שהם; ביחידות — לפי היחידות במבלט */
export function sheetsAtDie(qty: number, inSheets: boolean, perSheet: number): number {
  if (inSheets || !(perSheet > 1)) return Math.max(0, Math.round(qty));
  return Math.max(0, Math.ceil(qty / perSheet));
}

/** עבר את סף הגיליונות מאז חידוש הסכינים האחרון — לבדיקה, לא לזריקה */
export function needsKnives(totalSheets: number, knivesBase: number, limit: number): boolean {
  return limit > 0 && totalSheets - knivesBase >= limit;
}

/**
 * DOT שכתוב בטקסט (תיאור / פרטים): "Dot68997", "DOT 64130", "dot-156195C". בהזמנות רבות ה־DOT מופיע רק בתיאור.
 * מחזיר את המפתחות (dotKey), בלי כפילויות.
 */
export function dotsInText(text: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const m of String(text ?? "").matchAll(/\bdot\s*[-:]?\s*(\d{4,}[a-z]?)/gi)) {
    const key = dotKey(m[1]!);
    if (key) out.add(key);
  }
  return [...out];
}

/**
 * המבלט מתוך תיאור / פרטים. מספרי מבלט אצלנו:
 * • DGLW / DGLX / DGLZ + ספרות (DGLW6583), MY + ספרות (MY171593), DOT + ספרות (DOT159039, "Dot 164433") — בכל מקום בטקסט;
 * • אחרי "מבלט" ("מבלט: 161567", "מבלט DGLW6583");
 * • "מבלט:" ואחריו שם המוצר — המבלט בסוף אחרי מקף (245448: "מבלט: PAC STAGE, V1210\\V1040\\US10,WHITE - DGLW6583").
 * מק״ט כמו V1210 / US10 / PAC16002 — לא מבלט.
 */
export function dieInText(text: string | null | undefined): string {
  const raw = String(text ?? "");
  // אחרי "מבלט" / "DOT" — מספר (או קוד עם אותיות וספרות) מיד אחרי
  const labeled = /(?:מבלט|dot)\s*[:\-#]?\s*([A-Za-z]{0,6}\d{3,}[A-Za-z0-9]*)/i.exec(raw);
  if (labeled) return labeled[1]!;
  // תבניות מוכרות של מספר מבלט, בכל מקום
  const known = /(?<![A-Za-z0-9])(DGL[A-Z]\d{3,}[A-Za-z0-9]*|MY\d{5,}[A-Za-z0-9]*)(?![A-Za-z0-9])/i.exec(raw);
  if (known) return known[1]!.toUpperCase();
  // "מבלט" כתוב, אבל אחריו שם המוצר: המבלט הוא הקוד שבסוף, אחרי המקף האחרון
  if (!/מבלט/.test(raw)) return "";
  return /[-–]\s*([A-Za-z]{0,6}\d{4,}[A-Za-z0-9]*)\s*$/.exec(raw.trim())?.[1] ?? "";
}

/**
 * כל מספרי המבלט בטקסט של מייל (בלי כפילויות לפי dotKey):
 * • ליד "מבלט" / "פריסה" / DOT / die — המספר שאחריו (גם "מבלט מס' 163005", "FW: פריסה 158148", "die no. A1234").
 * • תבניות מוכרות בכל מקום: DGLW6583 (MAVLET), MY171593, DOT163005.
 * • supplier (מייל מספק מבלטים): גם אות לועזית אחת ו־4 ספרות (A1234, MAVLET). מחוץ למייל של ספק — רק ליד "מבלט",
 *   כדי לא לתפוס מק״טים כמו V1210.
 */
export function diesInMail(text: string | null | undefined, supplier: boolean): string[] {
  const raw = String(text ?? "");
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (d: string) => {
    const k = dotKey(d);
    // אותו מבלט בכתיב אחר (MTA134511 / "ק.אומן 134511", MY171593 / 171593) — פעם אחת
    const same = dieDigits(k) || k;
    if (!k || !/\d{3,}/.test(k) || seen.has(same)) return;
    seen.add(same);
    out.push(d);
  };
  for (const m of raw.matchAll(/(?:מבלט|פריסה|(?<![A-Za-z])(?:dot|die))\s*(?:מס(?:פר|['׳])?|no\.?|number|#)?\s*[:\-#.]?\s*([A-Za-z]{0,6}\d{3,}[A-Za-z0-9]*)/gi)) {
    // "DOT163005" — המספר עם המילה, כמו שנכתב
    add(/^dot$/i.test(m[0].replace(/[\s:#.\-\d].*$/, "")) && /^\d/.test(m[1]!) ? `DOT${m[1]}` : m[1]!);
  }
  // ספק כו: "ק.אומן 134511, 167198" — המספרים אחרי (גם כמה, מופרדים בפסיק / "ו")
  for (const m of raw.matchAll(/ק\.?\s*אומן\s*:?\s*((?:\d{5,7}\s*(?:,|ו|\s)\s*)*\d{5,7})/g)) for (const n of m[1]!.match(/\d{5,7}/g) ?? []) add(n);
  // MTA = מספר של ספק כו (MTA134511.pdf)
  for (const m of raw.matchAll(/(?<![A-Za-z0-9])(DGL[A-Z]\d{3,}[A-Za-z0-9]*|MY\d{5,}[A-Za-z0-9]*|DOT\d{4,}[A-Za-z0-9]*|MTA\d{5,})(?![A-Za-z0-9])/gi)) add(m[1]!.toUpperCase());
  // אות + 4 ספרות (MAVLET) — רק אצל ספק מבלטים, ולא כשכתוב לפניו שזה מק״ט ("מק״ט V1210", item / part / sku)
  if (supplier)
    for (const m of raw.matchAll(/(?<![A-Za-z0-9])([A-Za-z]\d{4})(?![A-Za-z0-9])/g)) {
      const before = raw.slice(Math.max(0, (m.index ?? 0) - 14), m.index ?? 0);
      if (/(?:מק["״'׳]?ט|item|part|sku|p\/n)\s*[:#.-]?\s*$/i.test(before)) continue;
      add(m[1]!.toUpperCase());
    }
  return out;
}

/** מק״ט שהוא בעצם DOT (במערכת הישנה מוצרים נרשמו לפעמים כ־"DOT68997") */
export function dotOfItemCode(itemCode: string | null | undefined): string {
  const code = String(itemCode ?? "").trim();
  return /^dot\s*[-:]?\s*\d{4,}/i.test(code) ? dotKey(code) : "";
}
