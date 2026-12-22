/**
 * שם לפקע מאוחדת (קומבינציה). המק״ט שלה (COMB/0010) חדש ונשאר; השם מתאר מה עליה:
 * • אותו סוג (אותו פריט), כמה תאריכי אספקה: המק״ט · המבלט · N תאריכים — "COMB/0010 · DGLW6583 · 5 תאריכים".
 * • כמה סוגים, או אותו סוג בתאריך אחד (בעלים 5.11, BOX1635: "השם צריך להיות החלק המשותף... ולפניו המילה מעורב"):
 *   המק״ט · מעורב · החלק המשותף בתיאורים והמבלט — "COMB/0037 · מעורב · מגש 2 שורות AKK160497".
 * • החלק המשותף: המילים שכל התיאורים מתחילים בהן, בלי המבלט ובלי "מבלט:". בלי חלק משותף: רק המבלט; גם בלי מבלט: רק "מעורב"
 *   (אותו סוג: שם הפריט במקומם). מספר לבד הוא לא חלק משותף, ועד 40 תווים, עד סוף מילה.
 * • מספר המבלט — מהמאפיין / מהמפרט (DOT), ואם אין — מהתיאור ("מבלט: DGLW6583", "Dot159039"); לא מהמק״ט.
 * • חלק אחד (לא איחוד): המק״ט והמבלט, ובלי מבלט — שם הפריט.
 * • בלי מק״ט קומבינציה (עוד לא נקבע): הכלל הקודם — שם הפריט, או "מעורב · א · ב".
 */
export type CombNamePart = {
  itemCode?: string | null;
  jobName?: string | null;
  jobNo?: string | null;
  description?: string | null;
  dueDate?: string | null;
  /** המבלט מהמאפיין / מהמפרט (DOT) */
  dot?: string | null;
};

import { dieInText } from "./dies";

export { dieInText };

const clean = (value: string | null | undefined) => {
  const text = String(value ?? "").trim();
  return text === "—" || text === "-" ? "" : text;
};

export function shortName(part: CombNamePart): string {
  return clean(part.itemCode) || clean(part.jobName) || clean(part.jobNo);
}

/** המבלט של חלק: המאפיין, ואם אין — מהתיאור. "DOT" שנכתב לפני המספר לא נכנס לשם */
function dieOf(part: CombNamePart): string {
  const own = clean(part.dot).replace(/^dot\s*[:\-.]?\s*(?=\d)/i, "");
  return own || dieInText(part.description);
}

const trimEdges = (text: string) => text.replace(/\s+/g, " ").replace(/^[\s\-–—,:;·.]+|[\s\-–—,:;·.]+$/g, "");

/** התיאור בלי המבלט ובלי המילה שלפניו: "מגש 2 שורות - מבלט: AKK160497" → "מגש 2 שורות" */
function textWithoutDie(part: CombNamePart): string {
  const die = dieOf(part).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const text = clean(part.description);
  const left = die ? text.replace(new RegExp(`(?:מבלט|פריסה|ק\\.?\\s*אומן|dot|mta)?\\s*[:.-]?\\s*${die}`, "iu"), " ") : text;
  return trimEdges(trimEdges(left).replace(/^(?:מבלט|פריסה)\s*:?\s*/u, ""));
}

const COMMON_MAX = 40;

/** המילים שכל התיאורים מתחילים בהן. "" כשאין, או כשנשאר מספר לבד */
function commonText(parts: CombNamePart[]): string {
  const texts = parts.map((part) => textWithoutDie(part).split(" "));
  const first = texts[0] ?? [];
  const words: string[] = [];
  for (const [i, word] of first.entries()) {
    if (!word || !texts.every((t) => t[i]?.toLowerCase() === word.toLowerCase())) break;
    if ([...words, word].join(" ").length > COMMON_MAX) break;
    words.push(word);
  }
  const common = trimEdges(words.join(" "));
  return /\p{L}{2}/u.test(common) ? common : "";
}

export function combName(parts: CombNamePart[], combCode = ""): string {
  const names: string[] = [];
  for (const part of parts) {
    const name = shortName(part);
    if (name && !names.some((seen) => seen.toLowerCase() === name.toLowerCase())) names.push(name);
  }
  const code = clean(combCode);
  if (!code) {
    if (names.length <= 1) return names[0] ?? "";
    if (names.length <= 3) return ["מעורב", ...names].join(" · ");
    return `מעורב · ${names.length} פריטים`;
  }
  // מבלט אחד משותף (בלי הבדלי אותיות); כמה מבלטים שונים — לא נבחר אחד מהם
  const dies = [...new Map(parts.map(dieOf).filter(Boolean).map((d) => [d.toUpperCase(), d])).values()];
  const die = dies.length === 1 ? dies[0]! : "";
  const dates = new Set(parts.map((p) => clean(p.dueDate).slice(0, 10)).filter(Boolean)).size;
  const shared = [commonText(parts), die].filter(Boolean).join(" ");
  if (names.length > 1) return [code, "מעורב", shared].filter(Boolean).join(" · ");
  if (parts.length > 1 && dates <= 1) return [code, "מעורב", shared || names[0]].filter(Boolean).join(" · ");
  const out = [code, die, dates > 1 ? `${dates} תאריכים` : ""].filter(Boolean);
  if (out.length === 1 && names[0]) out.push(names[0]);
  return out.join(" · ");
}
