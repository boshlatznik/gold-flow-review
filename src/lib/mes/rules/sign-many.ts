/**
 * חתימה אחת על כמה תעודות משלוח (בעלים 12.11.2026: "מנהל המחסן סורק מספר תעודות משלוח ... לצורך חתימה במסך הטלפון שלו.
 * חתימה עוברת למסך התעודות החתומות עבור כל תעודה (חתימה אחת מרוכזת)"; וגם באפליקציית הנהג).
 * הכללים כאן משותפים למסך המחסן (api/sign-many) ולאפליקציית הנהג (driver-app.server): מה עוצר תעודה, ומה עוצר רשימה.
 */

/** כמה תעודות לכל היותר בחתימה אחת. יותר מזה הוא כבר לא משלוח אחד */
export const MAX_SIGN_NOTES = 20;

export type SignNote = { docNo: string; customer: string; status: string; signedBy: string };

/** למה התעודה הזו לא נחתמת עכשיו. "" = אפשר */
export function noteSignProblem(n: SignNote): string {
  if (n.status === "cancelled") return `${n.docNo} מבוטלת: לא חותמים עליה, והסחורה לא יוצאת איתה`;
  if (n.status === "draft") return `${n.docNo} עוד טיוטה: קודם מנפיקים ומדפיסים אותה`;
  if (n.status === "shipped" || n.signedBy) return `${n.docNo} כבר נחתמה${n.signedBy ? ` (${n.signedBy})` : ""}`;
  if (n.status !== "issued") return `${n.docNo} לא במצב שאפשר לחתום עליו`;
  return "";
}

/**
 * חתימה אחת = מי שקיבל אצל לקוח אחד. תעודה של לקוח אחר לא נכנסת לאותה רשימה
 * (כמו "לקוח אחד לתעודה" וכמו קישור החתימה המשותף, שנשלח ללקוח אחד).
 */
export function otherCustomerProblem(list: SignNote[], next: SignNote): string {
  const first = list[0];
  if (!first || first.customer === next.customer) return "";
  return `${next.docNo} של ${next.customer}, והרשימה של ${first.customer}. חתימה אחת היא ללקוח אחד: חותמים עליה בנפרד`;
}

/** הבעיה הראשונה ברשימה כולה, לפני שחותמים. "" = כולן נחתמות יחד */
export function signListProblem(list: SignNote[]): string {
  if (list.length === 0) return "סורקים לפחות תעודה אחת";
  if (list.length > MAX_SIGN_NOTES) return `עד ${MAX_SIGN_NOTES} תעודות בחתימה אחת`;
  const seen = new Set<string>();
  for (const [i, n] of list.entries()) {
    if (seen.has(n.docNo)) return `${n.docNo} מופיעה פעמיים ברשימה`;
    seen.add(n.docNo);
    const own = noteSignProblem(n);
    if (own) return own;
    const other = otherCustomerProblem(list.slice(0, i), n);
    if (other) return other;
  }
  return "";
}

/** השורה בהיסטוריה של כל תעודה: על כמה תעודות ועל אילו נחתם באותה חתימה */
export function sharedSignNote(docNos: string[], self: string): string {
  const others = docNos.filter((d) => d !== self);
  return others.length ? ` · חתימה אחת על ${docNos.length} תעודות (גם ${others.join(", ")})` : "";
}
