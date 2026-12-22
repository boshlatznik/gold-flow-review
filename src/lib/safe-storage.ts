/**
 * sessionStorage / localStorage שלא זורקים (Sentry D: "SecurityError: The operation is insecure" — חלון פרטי, אחסון חסום, iframe).
 * כל קריאה וכתיבה בתוך try/catch; כשהאחסון לא זמין, הערך נשמר בזיכרון הדף (עד הטעינה הבאה), כך שהמסך ממשיך לעבוד.
 * בשרת (בלי window): בלי זיכרון בכלל — קריאה מחזירה null, כתיבה ומחיקה לא עושות כלום, keys() ריק. הזיכרון המשותף של המודול היה מדליף ערכים בין משתמשים. בלי JSX: נבדק גם בבדיקות השרת.
 */
export type SafeStore = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  /** המפתחות הידועים (האחסון והזיכרון) */
  keys(): string[];
};

type Backing = Pick<Storage, "getItem" | "setItem" | "removeItem"> & { length?: number; key?(i: number): string | null };

/** `backing` נקרא בכל פעולה (לא פעם אחת): הגישה ל־window.localStorage עצמה היא שזורקת SecurityError */
export function createSafeStorage(backing: () => Backing | null | undefined): SafeStore {
  const memory = new Map<string, string>();
  // הזיכרון הוא של הדפדפן בלבד: בשרת (SSR) המודול משותף לכל הבקשות, ושם ערך שנשמר היה מגיע למשתמש אחר (nativ-plant, הזמנה שנשמרה בדרך למסך אחר)
  const browser = () => typeof window !== "undefined";
  const open = (): Backing | null => {
    try {
      return backing() ?? null;
    } catch {
      return null;
    }
  };
  return {
    getItem(key) {
      try {
        const value = open()?.getItem(key);
        if (value != null) return value;
      } catch {
        // נופלים לזיכרון
      }
      return browser() ? (memory.get(key) ?? null) : null;
    },
    setItem(key, value) {
      try {
        const store = open();
        if (store) {
          store.setItem(key, value);
          memory.delete(key);
          return;
        }
      } catch {
        // מלא / חסום: נשמר בזיכרון
      }
      if (browser()) memory.set(key, value);
    },
    removeItem(key) {
      memory.delete(key);
      try {
        open()?.removeItem(key);
      } catch {
        // אין מה למחוק
      }
    },
    keys() {
      const found = new Set(browser() ? memory.keys() : []);
      try {
        const store = open();
        if (store && typeof store.length === "number" && store.key) for (let i = 0; i < store.length; i++) found.add(store.key(i) ?? "");
      } catch {
        // רק מה שבזיכרון
      }
      found.delete("");
      return [...found];
    },
  };
}

export const safeSession: SafeStore = createSafeStorage(() => (globalThis as { sessionStorage?: Storage }).sessionStorage);
export const safeLocal: SafeStore = createSafeStorage(() => (globalThis as { localStorage?: Storage }).localStorage);
