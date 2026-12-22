/**
 * מסך שנשאר פתוח מריץ את הקוד שהיה כשנטען, גם אחרי העלאה (בעלים 9.11: אייפון הדפיס שלט חתוך שעות אחרי התיקון). כאן: מתי מותר לטעון אותו מחדש.
 * בלי JSX ובלי מסד, נבדק גם בבדיקות השרת. הרכיב: components/new-version-reload.tsx
 */

/**
 * בדיקת הגרסה מ־/version.json. credentials:"omit": עם Skew Protection העוגייה __vdpl נועצת כל בקשה באותו מקור לפריסה הישנה,
 * ו־version.json היה מחזיר תמיד את הגרסה שנטענה — המסך לא היה מתעדכן לעולם. בלי עוגיות הבקשה מגיעה לפריסה האחרונה (מפרט 01).
 */
export const VERSION_FETCH = { cache: "no-store", credentials: "omit" } as const satisfies RequestInit;

/**
 * המזהה של הגרסה החיה: /api/version (פונקציה קלה, no-store), ואם אין תשובה תקינה — /version.json הסטטי. undefined = לא ידוע (בלי רשת / פיתוח).
 * `fetcher` מוזרק לבדיקות.
 */
export async function readLiveVersion(fetcher: (url: string, init: RequestInit) => Promise<Response> = (u, i) => fetch(u, i)): Promise<string | undefined> {
  for (const url of ["/api/version", "/version.json"]) {
    try {
      const res = await fetcher(url, VERSION_FETCH);
      if (!res.ok) continue;
      const id = ((await res.json()) as { id?: unknown }).id;
      if (typeof id === "string" && id !== "") return id;
    } catch {
      // הבא בתור
    }
  }
  return undefined;
}

/** שלוש דקות בלי מגע: מי שסיים פעולה כבר לא באמצעה */
export const IDLE_MS = 180_000;

/**
 * המסכים שמצבם בשרת: אפשר לטעון אותם מחדש גם בלי מעבר מסך. במסכים אחרים (הזמנה, הצעת מחיר) טקסט שעוד לא נשמר היה הולך לאיבוד.
 * גם מסך הכניסה ומסך ההחתמה (the owner 13.12, עובדת המשרד: דף כניסה שנפתח לפני העלאה הריץ את הקוד הישן ונחת במסך הבית במקום בהחתמה): אין בהם
 * עבודה שנשמרת, וההקלדה / החלון / שלוש הדקות שומרים גם עליהם.
 */
const IN_PLACE = /^\/(station|queue|centers|floor|login|punch)(\/|$)/;

let holds = 0;

/** שליחה שרצה ברקע (מדבקות, תעודה למדפסת): עד שהיא נגמרת לא טוענים מחדש. מחזיר את השחרור */
export function holdReload(): () => void {
  holds++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    holds--;
  };
}

export const reloadHeld = () => holds > 0;

/** "dev" או בלי מזהה: אין מה להשוות */
export function isNewBuild(current: string | undefined, remote: unknown): boolean {
  return Boolean(current) && current !== "dev" && typeof remote === "string" && remote !== "" && remote !== current;
}

export function mayReloadInPlace(state: { path: string; dialogOpen: boolean; typing: boolean; idleMs: number; held: boolean }): boolean {
  return IN_PLACE.test(state.path) && !state.dialogOpen && !state.typing && !state.held && state.idleMs >= IDLE_MS;
}
