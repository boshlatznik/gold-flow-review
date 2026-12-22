/**
 * שפת המסכים: מסכי העובד (בחירת תחנה, התור, התחנה וכל החלונות בתוכה) — כל השפות; שאר המסכים — עברית ואנגלית (screen-lang.ts, בעלים 16.11).
 * הבחירה נשמרת למשתמש (members.lang — נקבעת כבר במסך הכניסה, GuestLangProvider), ובתוך התחנה אותה שפה בלי לבחור שוב. הכיוון (rtl / ltr) מתחלף עם השפה.
 * כל שפה — קובץ נפרד (he.ts, en.ts...); מחוץ למסכי העובד useT מחזיר עברית, כך שאותם רכיבים נשארים בעברית במסכי מנהל.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { bookReady, loadBook, makeT, type T } from "./t";
import type { MessageKey } from "./he";
import { isLang, type Lang } from "./types";
import { screenLang, screenLangs } from "./screen-lang";
import { READY_LANGS } from "./t";
import { safeLocal } from "@/lib/safe-storage";

export { READY_LANGS, fill, loadBook, makeT, type T } from "./t";

/** השפה של מסך הכניסה במכשיר הזה: מה שנבחר בפעם האחרונה */
const GUEST_LANG = "nativ-login-lang";

/** langs: השפות שאפשר לבחור במסך הזה (בורר השפה מוצג כשיש יותר מאחת) */
type Ctx = { worker: boolean; lang: Lang; langs: Lang[]; setLang: (lang: Lang) => void };
const LangCtx = createContext<Ctx>({ worker: false, lang: "he", langs: ["he"], setLang: () => undefined });

/**
 * worker: המסך הוא מסך עובד (כל השפות). path: המסך — במסך מנהל עברית, ואנגלית במסך שתורגם (screen-lang.ts). initial: מה שנשמר למשתמש בשרת.
 * save: שמירת הבחירה בשרת (לכל המכשירים של המשתמש).
 */
export function WorkerLangProvider({ worker, path = "", initial, userId, save, children }: { worker: boolean; path?: string; initial: string; userId: string; save: (lang: Lang) => void; children: ReactNode }) {
  const key = `nativ-lang:${userId}`;
  const [chosen, setChosen] = useState<Lang>(isLang(initial) ? initial : "he");
  // המפעל מגיע קודם מהדפדפן (הפעם הקודמת) ואז מהשרת: השפה שנשמרה בשרת גוברת כשהיא מגיעה
  useEffect(() => {
    if (isLang(initial)) setChosen(initial);
  }, [initial]);
  useEffect(() => {
    // מטמון מקומי — אותה שפה מיד, גם לפני שהשרת עונה
    try {
      const cached = safeLocal.getItem(key);
      if (isLang(cached) && !isLang(initial)) setChosen(cached);
    } catch {
      // בלי אחסון מקומי — לפי השרת
    }
  }, [key, initial]);
  const setLang = useCallback(
    (lang: Lang) => {
      setChosen(lang);
      try {
        safeLocal.setItem(key, lang);
        safeLocal.setItem(GUEST_LANG, lang);
      } catch {
        // בלי אחסון מקומי — נשמר בשרת
      }
      save(lang);
    },
    [key, save],
  );
  const lang = screenLang(worker, chosen, path);
  const langs = useMemo(() => screenLangs(worker, path, READY_LANGS), [worker, path]);
  // מסך עובד כבר בשפה שלו: תרגום הדפדפן רק מקלקל ("cocoon" במקום פקע, בעלים 2.11). מסכי מנהל — עברית, והתרגום נשאר אפשרי בהם
  useEffect(() => {
    const root = document.documentElement;
    if (worker) root.setAttribute("translate", "no");
    else root.removeAttribute("translate");
    root.classList.toggle("notranslate", worker);
    root.lang = lang;
  }, [worker, lang]);
  // ספר השפה נטען רק כשצריך. עד שהוא מגיע — לא מציגים את המסך בעברית ואז מחליפים (המסך היה קופץ)
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (bookReady(lang)) return;
    let live = true;
    void loadBook(lang).then(() => live && setLoaded((n) => n + 1));
    return () => {
      live = false;
    };
  }, [lang]);
  const value = useMemo(() => ({ worker, lang, langs, setLang }), [worker, lang, langs, setLang]);
  if (!bookReady(lang)) return null;
  return <LangCtx.Provider value={value}>{children}</LangCtx.Provider>;
}

/** לפני הכניסה (בעלים 1.11.2026: "חסר החלפת שפה בכניסה"): אין עדיין משתמש, אז השפה נזכרת במכשיר. עד שספר השפה נטען — עברית */
export function GuestLangProvider({ children }: { children: ReactNode }) {
  const [chosen, setChosen] = useState<Lang>("he");
  useEffect(() => {
    try {
      const cached = safeLocal.getItem(GUEST_LANG);
      if (isLang(cached)) setChosen(cached);
    } catch {
      // בלי אחסון מקומי — עברית
    }
  }, []);
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (bookReady(chosen)) return;
    let live = true;
    void loadBook(chosen).then(() => live && setLoaded((n) => n + 1));
    return () => {
      live = false;
    };
  }, [chosen]);
  const setLang = useCallback((lang: Lang) => {
    setChosen(lang);
    try {
      safeLocal.setItem(GUEST_LANG, lang);
    } catch {
      // בלי אחסון מקומי — רק עכשיו
    }
  }, []);
  const lang: Lang = bookReady(chosen) ? chosen : "he";
  const value = useMemo(() => ({ worker: true, lang, langs: READY_LANGS, setLang }), [lang, setLang]);
  return <LangCtx.Provider value={value}>{children}</LangCtx.Provider>;
}

/** הטקסטים במסך הנוכחי (במסך מנהל — עברית) */
export function useT(): T & { worker: boolean; chosen: Lang; langs: Lang[]; setLang: (lang: Lang) => void } {
  const ctx = useContext(LangCtx);
  const t = useMemo(() => makeT(ctx.lang), [ctx.lang]);
  return { ...t, worker: ctx.worker, chosen: ctx.lang, langs: ctx.langs, setLang: ctx.setLang };
}

export type { Lang, MessageKey };
