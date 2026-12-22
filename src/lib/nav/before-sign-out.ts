/** מסך עם עבודה פתוחה (טופס הזמנה) שומר אותה לפני שיוצאים מהמערכת: אחרי היציאה השרת כבר לא מקבל אותה */
let before: (() => Promise<unknown>) | null = null;

export function setBeforeSignOut(fn: () => Promise<unknown>): () => void {
  before = fn;
  return () => {
    if (before === fn) before = null;
  };
}

export async function runBeforeSignOut(): Promise<void> {
  try {
    await before?.();
  } catch {
    // לא נשמר: היציאה לא נעצרת בגלל זה
  }
}
