/**
 * שינוי סדר התהליך (כמו במערכת הישנה: "הכנס מספר לשינוי תהליך", וגם בגרירה):
 * • moveTo — מעבירים מקום אחד בסדר למקום שהוזן; השאר זזות בהתאם (קדם דפוס ב־2, מזינים 3 → ב־3, מה שהיה ב־3 זז ל־2).
 * • insertAt — תחנה שלא בתהליך נכנסת למקום שהוזן; אחרון + 1 = בסוף.
 * • removeAt — מסירים מופע אחד (תחנה כפולה — רק המופע שנבחר).
 * fixed = כמה מקומות בראש הסדר נעולים (תחנות שעברו ברצפה): לא זזים, ולא נכנסים לפניהם.
 * מספרים: 1 = המקום הראשון. מספר לא חוקי — positionError מחזיר למה (והפעולה לא נעשית).
 */
export function positionError(route: string[], pos: number, fixed: number, adding: boolean): string {
  const last = route.length + (adding ? 1 : 0);
  if (!Number.isInteger(pos) || pos < 1) return "רשמו מספר מקום (1 ומעלה)";
  if (pos > last) return adding ? `אפשר עד ${last} (${last} = בסוף)` : `אפשר עד ${last} — יש ${route.length} תחנות`;
  if (pos <= fixed) return `המקומות 1–${fixed} נעולים (תחנות שעברו). אפשר מ־${fixed + 1}`;
  return "";
}

export function moveTo(route: string[], from: number, pos: number, fixed = 0): string[] {
  if (from < fixed || from >= route.length || positionError(route, pos, fixed, false)) return route;
  const next = route.filter((_, i) => i !== from);
  next.splice(pos - 1, 0, route[from]!);
  return next;
}

export function insertAt(route: string[], id: string, pos: number, fixed = 0): string[] {
  if (positionError(route, pos, fixed, true)) return route;
  const next = [...route];
  next.splice(pos - 1, 0, id);
  return next;
}

export function removeAt(route: string[], at: number, fixed = 0): string[] {
  if (at < fixed || at >= route.length) return route;
  return route.filter((_, i) => i !== at);
}

/**
 * ממתין למשלוח תמיד אחרון, בכל תהליך (בעלים 11.11: "ממתין למשלוח יהיה אחרון בכל מקרה - תמיד יהיה אחרון בכל תהליך").
 * תחנה שנוספת אחריו נכנסת לפניו; פעם אחת בלבד
 */
export function shipLast(route: string[]): string[] {
  return route.includes("ship") ? [...route.filter((id) => id !== "ship"), "ship"] : route;
}

/**
 * ניתוב משלה לפקע בן (בעלים 11.11: "אם בוחרים תהליך לתת פקע - הממתין למשלוח עובר מהפקע הראשית לכל תתי הפקעות"):
 * מה שנבחר, ובסוף ממתין למשלוח, גם כשלא סומן. רק ממתין למשלוח = ישר למשלוח אחרי השטאנץ. ריק = הבן ממשיך בתהליך המשותף, כמו היום
 */
export function ownPartRoute(chosen: string[]): string[] {
  const own = [...new Set(chosen.filter((id) => id !== "ship"))];
  return own.length || chosen.includes("ship") ? [...own, "ship"] : [];
}
