/**
 * מה נסרק מהשילוט → מספר הפקע.
 * תווית מיכל (QR): שורה "פקע: 245355 | מק״ט: …". קישור למסך העובד: /station/<מזהה>. ברקוד פשוט: המספר עצמו
 * (גם עם כוכביות של Code 39, ומספרי המערכת הישנה כמו 191161C).
 * שלט משטח (QR): הפקע שהמשטח הולך אליה — שורת "יעד: 245353/2 · הדבקה" (בשלט ישן "245353/מ2") — ולא פקע האם שבשורת "פקע:"
 * (פקע האם נשארת בתחנה הקודמת; המשטח ממתין בתחנת היעד כתת־פק״ע).
 *
 * לא עושה: לא ניגש למסד ולא מחליט לאן לעבור.
 */

import { flowFromScan } from "./flow";

export type ScanTarget = { woId: string } | { code: string } | null;

export function jobFromScan(raw: string): ScanTarget {
  const text = raw.trim();
  if (!text) return null;
  const link = text.match(/\/station\/([0-9a-f-]{20,})/i);
  if (link) return { woId: link[1]! };
  // ה־QR של השלט / המיכל מאז 29.10: כתובת מסלול הפקע — c הוא המשטח (או הפקע של המיכל)
  const flow = flowFromScan(text);
  if (flow?.code) return { code: flow.code };
  if (/^\s*שילוט משטח/.test(text)) {
    const dest = text.match(/^\s*יעד\s*:\s*(\d[A-Za-z0-9]*(?:\/מ?\d+)+)/m);
    if (dest) return { code: dest[1]!.toUpperCase() };
  }
  // מספר של פקע מאוחדת בלי קישור (ברקוד רגיל / הקלדה / "פקע: A+B+C"): כל המחרוזת, לא רק המספר הראשון
  const combined = text.replace(/^\s*פקע\s*:?\s*/, "").replace(/^\*+|\*+$/g, "").trim();
  if (/^[A-Za-z0-9/+… -]{9,90}$/.test(combined) && comboMembers(combined).length) return { code: combined.toUpperCase() };
  const labeled = text.match(/פקע\s*:?\s*([A-Za-z0-9/-]{3,20})/);
  if (labeled) return { code: labeled[1]!.toUpperCase() };
  const plain = text.replace(/^\*+|\*+$/g, "").trim();
  if (/^[A-Za-z0-9/-]{3,20}$/.test(plain)) return { code: plain.toUpperCase() };
  const any = text.match(/\b(\d{5,7}[A-Za-z]?)\b/);
  return any ? { code: any[1]!.toUpperCase() } : null;
}

/**
 * מספר של פקע מאוחדת ("1003477+1003480+1003570+1003479") → מספרי הפקעות שבה (CTO + הבעלים 29.11, למינציה: שלט הפקע של COMB/0071
 * נסרק "פקע … לא נמצאה"). המספר של האיחוד משתנה כשחלק נכנס / יוצא או מתחלף הסדר, והשלט שהודפס קודם נשאר עם הישן;
 * לכן מחפשים לפי החברים, לא לפי המחרוזת. גם כשה־+ הפך לרווח בקישור (‏/f?c=…), "…+2" של מספר מקוצר, "-2" בסוף,
 * ו־"/1" של משטח של האיחוד ("1003479+1003480+1003570+1003477…+2/1" בייצור). פחות משני מספרים — [] (מספר רגיל).
 */
export function comboMembers(code: string): string[] {
  let text = String(code ?? "").trim().toUpperCase();
  if (!/[+\s]/.test(text)) return [];
  const plus = text.includes("+");
  // משטח של האיחוד ("…/1"): הסיומת היא לא חבר
  text = text.replace(/\/\d{1,4}$/, "");
  // "A+B…+2": הספירה אחרי ה־… היא לא מספר פקע
  text = text.replace(/…\+?\d{0,3}$/, "").replace(/…/g, "");
  const tokens = text.split(/[+\s]+/).map((t) => t.trim()).filter(Boolean);
  // "-2", "-3" של איחוד שמספרו היה תפוס — על המספר האחרון בלבד
  if (tokens.length) tokens[tokens.length - 1] = tokens[tokens.length - 1]!.replace(/^([A-Z]{0,4}\d{4,}[A-Z]?)-\d{1,3}$/, "$1");
  // מספר פקע: ספרות (עם אותיות של המערכת הישנה לפניהן / אחריהן: 191161C, 245353D)
  const job = (t: string) => /^[A-Z]{0,4}\d{4,}[A-Z]?$/.test(t);
  // בלי "+" (רק רווחים): רק כשכל המילים הן מספרי פקע — חיפוש חופשי ("PAC30001 box") הוא לא איחוד
  if (!plus && !tokens.every(job)) return [];
  const out = [...new Set(tokens.filter(job))];
  return out.length >= 2 ? out : [];
}

/**
 * הקוד הקצר של איחוד ("COMB/0071", עם "/1" למשטח שלו): מה שהשלט החדש של פקע מאוחדת נושא במקום מחרוזת החברים
 * (comb_code של הפקע — המזהה של האיחוד עצמו, לא תלוי בסדר ובחברים שנכנסו / יצאו). מקבל גם כתובת מסלול (‏/f?c=…).
 * null — לא קוד איחוד.
 */
export function combIdOf(text: string): { comb: string; pallet: string } | null {
  const raw = String(text ?? "").trim();
  const flow = flowFromScan(raw)?.code;
  const t = (flow || raw).replace(/^\*+|\*+$/g, "").trim().toUpperCase();
  // משטח של משטח ("COMB/0071/1/2": השלט המעורב של משטח 2 שיצא מהשטאנץ ממשטח 1 של האיחוד) — כל המספרים, לפי הסדר
  const m = /^COMB\/(\d{1,6})((?:\/מ?\d{1,4})*)$/.exec(t);
  return m ? { comb: `COMB/${String(Number(m[1])).padStart(4, "0")}`, pallet: m[2]!.replace(/\/מ/g, "/").replace(/^\//, "") } : null;
}

/**
 * מה מודפס כקוד של שלט: האיחוד הקצר (עם מספר המשטח), או המספר כמו שהוא כשאין קוד איחוד.
 * full — כל מספרי המשטח ("COMB/0071/1/2"), לשלט משטח מעורב: הבנים שעליו לא נקראים כמו המשטח, אז הסריקה צריכה את המשטח המדויק
 * (בשלט רגיל המספר האחרון מספיק: התחנה מוצאת את התת־פקע שמתחילה בו).
 */
export function signScanCode(jobNo: string, combCode: string | undefined, full = false): string {
  if (!combCode || !jobNo.includes("+")) return jobNo;
  if (full) {
    const all = /((?:\/מ?\d{1,4})+)$/.exec(jobNo)?.[1]?.replace(/\/מ/g, "/") ?? "";
    return `${combCode}${all}`;
  }
  const pallet = /\/מ?(\d{1,4})$/.exec(jobNo)?.[1];
  return pallet ? `${combCode}/${pallet}` : combCode;
}
