/** הטקסטים לפי שפה — פונקציות טהורות (בלי React) */
import { centerName } from "@/lib/mes/catalog";
import { bareDot } from "@/lib/mes/rules/dies";
import type { Book } from "./book";
import { he, type MessageKey } from "./he";
import { langInfo, type Lang } from "./types";

export const HE: Book = { ui: he, centers: {}, traits: {}, moves: {}, server: {}, values: {} };
/** עברית תמיד בקוד; שאר השפות נטענות רק כשעובד בחר אותן (loadBook) — לא אצל כל משתמש */
const BOOKS: Partial<Record<Lang, Book>> = { he: HE };
const LOADERS: Record<Exclude<Lang, "he">, () => Promise<Book>> = {
  en: () => import("./en").then((m) => m.en),
  th: () => import("./th").then((m) => m.th),
  hi: () => import("./hi").then((m) => m.hi),
};
const loading = new Map<Lang, Promise<void>>();

/** הספר של השפה כבר בזיכרון */
export function bookReady(lang: Lang): boolean {
  return Boolean(BOOKS[lang]);
}

/** טעינת ספר השפה (פעם אחת). עברית — מיד */
export function loadBook(lang: Lang): Promise<void> {
  if (BOOKS[lang] || lang === "he") return Promise.resolve();
  let p = loading.get(lang);
  if (!p) {
    p = LOADERS[lang]().then((book) => {
      BOOKS[lang] = book;
    });
    loading.set(lang, p);
    p.catch(() => loading.delete(lang));
  }
  return p;
}

/** השפות שאפשר לבחור עכשיו (קובץ מלא) */
export const READY_LANGS: Lang[] = ["he", "en", "th", "hi"];

/**
 * {dot} מופיע בטקסטים אחרי המילה DOT — ערך שכבר מתחיל ב־DOT מוצג בלעדיה (לא "DOT DOT132573"),
 * ומבלט שאינו של ספק כו (מתחיל באות: W9206, X3260, DGLX2542) — בלי המילה DOT בכלל (משתמש, 15.10.2026)
 */
export function fill(text: string, vars?: Record<string, string | number>): string {
  if (!vars) return text;
  const dot = "dot" in vars ? bareDot(String(vars.dot)) : "";
  const lettered = /^[A-Za-z]/.test(dot);
  return text
    .replace(/DOT \{dot\}/g, lettered ? "{dot}" : "DOT {dot}")
    .replace(/\{(\w+)\}/g, (all, k: string) => (k in vars ? (k === "dot" ? dot : String(vars[k])) : all));
}

type ServerPattern = { re: RegExp; names: string[]; text: string };
const PATTERNS = new WeakMap<Book, ServerPattern[]>();

/** הודעות עם {x} בספר, הספציפית קודם: יותר טקסט קבוע גובר, כדי ש"{name} ריק" לא יבלע הודעה ארוכה יותר */
function serverPatterns(book: Book): ServerPattern[] {
  const known = PATTERNS.get(book);
  if (known) return known;
  const list = Object.entries(book.server)
    .filter(([he]) => he.includes("{"))
    .map(([he, text]) => {
      const names: string[] = [];
      const source = he
        .split(/(\{\w+\})/)
        .map((part) => {
          const name = /^\{(\w+)\}$/.exec(part)?.[1];
          if (!name) return part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          names.push(name);
          return "([\\s\\S]+?)";
        })
        .join("");
      return { re: new RegExp(`^${source}$`), names, text, fixed: he.replace(/\{\w+\}/g, "").length };
    })
    .sort((a, b) => b.fixed - a.fixed);
  PATTERNS.set(book, list);
  return list;
}

/**
 * נוסח מלא, אחר כך נוסח עם משתנים. ערך שנכנס למשתנה עובר אותו תרגום ("פקע 5 · משטח 2" בתוך הודעה),
 * ושם תחנה בעברית הופך לשם התחנה בשפה. שם לקוח, מכונה ועובד לא נמצאים בספר ונשארים כמו שהוזנו.
 */
export function serverText(book: Book, text: string, depth = 0): string {
  const exact = book.server[text];
  if (exact !== undefined) return exact;
  // מק״ט ושם באנגלית — אין מה לחפש, וזה רוב מה שעובר כאן בכל שורה בתור
  if (!/[֐-׿]/.test(text)) return text;
  if (depth < 3) {
    for (const p of serverPatterns(book)) {
      const m = p.re.exec(text);
      if (!m) continue;
      return p.names.reduce((out, name, i) => out.replace(`{${name}}`, () => serverText(book, m[i + 1]!, depth + 1)), p.text);
    }
  }
  for (const id of Object.keys(book.centers)) if (centerName(id) === text) return book.centers[id]!;
  return text;
}

export type T = {
  lang: Lang;
  dir: "rtl" | "ltr";
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
  /** שם תחנה לפי מזהה (שם מותאם של המפעל — כמו שהוזן, בעברית) */
  center: (id: string) => string;
  /** תווית מאפיין של תחנה */
  trait: (centerId: string, key: string, fallback: string) => string;
  /** סוג תנועה */
  move: (kind: string, fallback: string) => string;
  /** הודעה מהשרת או מכלל (בעברית) — מתורגמת אם היא בספר (גם עם {x} למה שמשתנה), אחרת כמו שהיא */
  server: (text: string) => string;
  /** ערך קבוע של מאפיין ("מט", "יורו"): לתצוגה בלבד, מה שנשמר נשאר בעברית */
  value: (text: string) => string;
  num: (n: number) => string;
};

export function makeT(lang: Lang): T {
  const book = BOOKS[lang] ?? HE;
  const info = langInfo(lang);
  return {
    lang,
    dir: info.dir,
    t: (key, vars) => fill(book.ui[key] ?? he[key], vars),
    center: (id) => book.centers[id] ?? centerName(id),
    trait: (centerId, key, fallback) => book.traits[`${centerId}.${key}`] ?? fallback,
    move: (kind, fallback) => book.moves[kind] ?? fallback,
    server: (text) => serverText(book, text),
    value: (text) => book.values[text] ?? text,
    num: (n) => n.toLocaleString(info.locale),
  };
}

