/**
 * מעבר שני (Rework): אותה תחנה מופיעה שוב בניתוב של פקע, אחרי שכבר עברה בה.
 *
 * אחריות: לסמן אילו מקומות בניתוב הם מעבר חוזר, ולתת לכל מקום את מספר המעבר שלו (1, 2…).
 * לא עושה: לא שומר ניתוב (release.ts) ולא מזיז פקע בין תחנות (station.ts).
 */

/** לכל מקום בניתוב: האם הוא מעבר חוזר, ומספר המעבר בתחנה הזו */
export function passes(centers: string[]): { centerId: string; rework: boolean; pass: number }[] {
  const seen = new Map<string, number>();
  return centers.map((centerId) => {
    const pass = (seen.get(centerId) ?? 0) + 1;
    seen.set(centerId, pass);
    return { centerId, rework: pass > 1, pass };
  });
}

/** התחנה שבה הפקע מתפצלת (קומבינציה נסגרת, הבנים יוצאים לרצפה) */
/** תחנות בלי מעבר נוסף (Rework): נייר נחתך ומוכן פעם אחת; ממתין למשלוח — פעם אחת, בסוף */
export const NO_REWORK = new Set(["paper", "ship"]);
export const canRework = (centerId: string) => !NO_REWORK.has(centerId);

export const SPLIT_CENTER = "die";

/** המקום בניתוב שבו מתבצע הפיצול: מעבר מספר splitPass בשטאנץ (ברירת מחדל — הראשון). -1 כשאין שטאנץ או אין מעבר כזה */
export function splitIndex(centers: string[], splitPass = 1): number {
  let seen = 0;
  for (let i = 0; i < centers.length; i++) {
    if (centers[i] !== SPLIT_CENTER) continue;
    seen += 1;
    if (seen === splitPass) return i;
  }
  return -1;
}

/** שלב הפיצול בפקע: השלב המסומן split, ואם אין סימון — השטאנץ הראשון (כמו לפני שהיה מעבר שני) */
export function splitStepOf<T extends { centerId: string; seq: number; split?: boolean }>(steps: T[]): T | undefined {
  const sorted = [...steps].sort((a, b) => a.seq - b.seq);
  return sorted.find((s) => s.split) ?? sorted.find((s) => s.centerId === SPLIT_CENTER);
}

/** מספר המעבר בשטאנץ שבו מתבצע הפיצול (1 כשאין סימון) */
export function splitPassOf<T extends { centerId: string; seq: number; split?: boolean }>(steps: T[]): number {
  const step = splitStepOf(steps);
  if (!step) return 1;
  return [...steps].sort((a, b) => a.seq - b.seq).filter((s) => s.centerId === SPLIT_CENTER && s.seq <= step.seq).length;
}

/**
 * פיצול ליחידות בשטאנץ: בפקע רגילה שהכמות שלה נשמרה בגיליונות (מסך השחרור, יותר מיחידה בגיליון), הכמות עד שלב הפיצול (כולל) היא בגיליונות,
 * ואחריו ביחידות (גיליונות × יחידות במבלט). בקומבינציה לא ממירים — הבנים כבר ביחידות.
 */
export function convertsToUnits(perSheet: number, partCount: number, qtyInSheets: boolean): boolean {
  return qtyInSheets && perSheet > 1 && partCount === 0;
}

/* היחידה של כמות בשלב (גיליונות / יחידות): stepUnit ב־rules/qty-unit.ts. reportUnit הוסר (הבעלים 2.12): בקומבינציה הוא ענה "יחידות" */

/** תחנת החיתוך: ביציאה ממנה הכמות בגיליונות מוכפלת בחיתוך של הפקע (sheet_cut) */
export const CUT_CENTER = "cut";
/** חיתוך מקסימלי (לכמה חלקים חותכים גיליון): בישנה יש "פ.גיליון" 69 (168469C) — לא נחתך ל־50 */
export const MAX_CUT = 500;

/** המקום בניתוב של מעבר מספר cutPass בחיתוך (-1 כשאין) */
export function cutIndex(centers: string[], cutPass = 1): number {
  let seen = 0;
  for (let i = 0; i < centers.length; i++) {
    if (centers[i] !== CUT_CENTER) continue;
    seen += 1;
    if (seen === cutPass) return i;
  }
  return -1;
}

/** שלב ההכפלה בחיתוך: השלב המסומן cutMult, ואם אין סימון — החיתוך הראשון (כמו קודם) */
export function cutStepOf<T extends { centerId: string; seq: number; cutMult?: boolean }>(steps: T[]): T | undefined {
  const sorted = [...steps].sort((a, b) => a.seq - b.seq);
  return sorted.find((s) => s.cutMult && s.centerId === CUT_CENTER) ?? sorted.find((s) => s.centerId === CUT_CENTER);
}

/** מספר המעבר בחיתוך שבו הכמות מוכפלת (1 כשאין סימון) */
export function cutPassOf<T extends { centerId: string; seq: number; cutMult?: boolean }>(steps: T[]): number {
  const step = cutStepOf(steps);
  if (!step) return 1;
  return [...steps].sort((a, b) => a.seq - b.seq).filter((s) => s.centerId === CUT_CENTER && s.seq <= step.seq).length;
}

/**
 * החיתוך שעובר מפקע מקור: רק כשבמקור החיתוך לפני השטאנץ (שם הוא מכפיל את הגיליונות). חיתוך אחרי השטאנץ, או ניתוב בלי חיתוך —
 * אין חיתוך גיליון (CTO + הבעלים 2.12: "התהליך הפוך - קודם שטאנץ אחכ חיתוך". 183414C: שטאנץ ואז חיתוך 13, וההעתקה ל־COMB/0066
 * הביאה "חיתוך 13" שבמתכנן הפך ל־13 מקומות ובחיתוך הכפיל ×13). בלי שטאנץ במקור — החיתוך כמו שהוא.
 */
export function carriedCut<T extends { centerId: string; seq: number; split?: boolean; cutMult?: boolean }>(steps: T[], sheetCut: number | null | undefined): number {
  const cut = Math.max(1, Number(sheetCut) || 1);
  if (cut === 1) return 1;
  const cutStep = cutStepOf(steps);
  if (!cutStep) return 1;
  const split = splitStepOf(steps);
  return !split || cutStep.seq < split.seq ? cut : 1;
}

/**
 * חיתוך אחרון שמפריד את הסוגים (הבעלים 2.12, COMB/0066: "רק 1 למבלט", "יש 13 חיתוכים - חיתוך תחנה אחרונה מפצל את הסוגים (מתפקד כמו שטאנץ)"):
 * בגיליון (קומבינציה) שבו החיתוך בא אחרי השטאנץ ואחריו רק אריזה / משלוח, החיתוך הוא שלב הפיצול — שם הגיליון מתפצל לבנים
 * לפי המקומות, והשטאנץ רץ על כל הגיליון (×1, בלי פיצול). המקום בניתוב, או -1. משמש בהעתקה מגיליון של המערכת הישנה (183414C).
 */
export function finalCutSplit(centers: string[]): number {
  const die = centers.indexOf(SPLIT_CENTER);
  if (die < 0) return -1;
  for (let i = centers.length - 1; i > die; i--) {
    if (centers[i] === CUT_CENTER) return centers.slice(i + 1).every((c) => c === "pack" || c === "ship") ? i : -1;
  }
  return -1;
}

/** הכמות מוכפלת ביציאה מהשלב הזה? רק במעבר החיתוך המסומן, פעם אחת, וכשהכמות עוד בגיליונות */
export function cutMultipliesAt<T extends { id: string; centerId: string; seq: number; cutMult?: boolean }>(
  steps: T[],
  stepId: string | undefined,
  sheetCut: number,
  cutStepId: string | null | undefined,
  inSheets: boolean,
): boolean {
  return Boolean(stepId) && cutStepOf(steps)?.id === stepId && sheetCut > 1 && !cutStepId && inSheets;
}

type MarkStep = { centerId: string; seq: number; status?: string; split?: boolean; cutMult?: boolean };

/**
 * למה אי אפשר להזיז את ההכפלה בפקע הזו ("" = אפשר). fixed = כמה שלבים מראש הניתוב נעולים (route-lock).
 * אחרי מה שכבר נרשם ברצפה ההכפלה לא זזה: הכמות כבר הוכפלה, או שכבר עובדים בחיתוך המסומן (ואולי יצא ממנו משטח מוכפל),
 * או שהשטאנץ כבר הפך את הכמות ליחידות.
 */
export function cutMarkFrozen<T extends MarkStep>(steps: T[], fixed: number, cutStepId: string | null | undefined): string {
  if (cutStepId) return "הכמות כבר הוכפלה בחיתוך, ואי אפשר להזיז את ההכפלה";
  const sorted = [...steps].sort((a, b) => a.seq - b.seq);
  const split = splitStepOf(sorted);
  if (split?.status === "done") return "השטאנץ כבר הפך את הכמות ליחידות, ואי אפשר להזיז את ההכפלה";
  const mark = cutStepOf(sorted);
  if (!mark) return "";
  const at = sorted.findIndex((s) => s.seq === mark.seq);
  return at < fixed ? `כבר עבדו בחיתוך של שלב ${at + 1}, ואי אפשר להזיז ממנו את ההכפלה` : "";
}

/** הבדיקה בשרת לפני שמירת ניתוב: האם המעבר שנבחר סותר את מה שכבר נרשם. "" = תקין */
export function cutMarkProblem<T extends MarkStep>(steps: T[], fixed: number, cutStepId: string | null | undefined, cutPass: number, centers: string[]): string {
  if (cutPass === cutPassOf(steps)) return "";
  const frozen = cutMarkFrozen(steps, fixed, cutStepId);
  if (frozen) return frozen;
  const at = cutIndex(centers, cutPass);
  return at >= 0 && at < fixed ? `מעבר ${cutPass} בחיתוך (שלב ${at + 1}) כבר עבר. אפשר לסמן רק מעבר שעוד לפני הפקע` : "";
}

export type CutPlace = { i: number; pass: number; after: boolean; open: boolean };

/**
 * מעברי החיתוך בניתוב, ואיזה מהם אפשר לסמן להכפלה. פקע רגילה: כולם, גם אחרי הפיצול. פקע מאוחדת: רק עד הפיצול, כי היא נסגרת בשטאנץ.
 * splitAt = מקום הפיצול בניתוב (כשאין שטאנץ: אורך הניתוב).
 */
export function cutPlacesOf(centers: string[], splitAt: number, o: { combo: boolean; fixed: number; frozen: boolean }): CutPlace[] {
  return passes(centers).flatMap((p, i) =>
    p.centerId === CUT_CENTER ? [{ i, pass: p.pass, after: i > splitAt, open: !o.frozen && i >= o.fixed && !(o.combo && i > splitAt) }] : [],
  );
}

/** המעבר שמסומן בפועל: המעבר שנבחר, ואם אי אפשר לסמן אותו (פקע מאוחדת, אחרי הפיצול) — החיתוך הראשון שאפשר */
export function activeCutPlace(places: CutPlace[], cutPass: number, combo: boolean): CutPlace | undefined {
  const can = combo ? places.filter((p) => !p.after) : places;
  return can.find((p) => p.pass === cutPass) ?? can[0];
}

/** לחיצה בשורת הבחירה: על מעבר אחר — הוא; על המסומן — ההכפלה עוברת למעבר הפתוח הבא (בשני מעברים זו החלפה). אין לאן — נשאר */
export function cutPassOnClick(places: CutPlace[], active: number, clicked: number): number {
  if (clicked !== active) return places.find((p) => p.pass === clicked)?.open ? clicked : active;
  const open = places.filter((p) => p.open && p.pass !== active);
  return (open.find((p) => p.pass > active) ?? open[0])?.pass ?? active;
}

/** מה הבחירה עושה לכמויות, במילים ובמספרים של הפקע. "" כשהכמות לא בגיליונות, או שאין הכפלה */
export function cutEffect(o: { qty: number; perSheet: number; sheetCut: number; qtyInSheets: boolean; step: number; after: boolean }): string {
  if (o.sheetCut <= 1 || !convertsToUnits(o.perSheet, 0, o.qtyInSheets)) return "";
  const he = (n: number) => n.toLocaleString("he-IL");
  const units = he(Math.round(o.qty * o.perSheet));
  return o.after
    ? `הכפלה בשלב ${o.step}: עד השטאנץ ${he(o.qty)} גיליונות שלמים. ביציאה מהשטאנץ ${units} יח׳ לפי כל המקומות על הגיליון, והחיתוך בשלב ${o.step} לא מכפיל שוב.`
    : `הכפלה בשלב ${o.step}: ביציאה מהחיתוך ${he(o.qty)} גיליונות הופכים ל־${he(o.qty * o.sheetCut)}, עד השטאנץ. ביציאה מהשטאנץ ${units} יח׳.`;
}

export const UNIT_LABEL = { sheets: "גיליונות", units: "יח׳" } as const;
