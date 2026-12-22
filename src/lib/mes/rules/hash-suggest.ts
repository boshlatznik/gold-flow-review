/**
 * השלמה אוטומטית ב־/hash (בעלים 23.11): לקוח לפי מפתח או שם (מכיל, בלי הבדל באותיות ובפיסוק), ופריט לפי כל חלק מהשם או המק״ט.
 * "דוח לפי תאריכים" קיבל שם שהוקלד כמפתח (אם.אי.אס. מדיקל…) ושאל את חשבשבת AccountKey = <השם>: 0 מסמכים בלי שום הסבר. כאן השם נפתר למפתח
 * מתוך רשימת הלקוחות שכבר נטענת (בהיקף של המשתמש: סוכן רואה רק את שלו), ושם שלא נפתר ללקוח אחד לא נשלח בכלל.
 * טהור, בלי React: נבדק בבדיקות השרת. הרכיב: components/hash-combobox.tsx
 */

export const SUGGEST_MAX = 20;
export const SUGGEST_DEBOUNCE_MS = 200;

/** סימני כיוון (LRM/RLM, LRE..RLO, PDF, LRI..PDI) שמגיעים עם שמות שהועתקו מחשבשבת: בלתי נראים, ושוברים התאמה */
const BIDI = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const FINALS: Record<string, string> = { ך: "כ", ם: "מ", ן: "נ", ף: "פ", ץ: "צ" };
/** פיסוק ורווחים לא משנים: "אם.אי.אס. מדיקל" = "אם אי אס מדיקל"; גרשיים וגרש, מקף ונקודות נשמטים; אותיות סופיות = רגילות ("שלומ" מוצא "שלום") */
export function norm(text: string): string {
  return text
    .replace(BIDI, "")
    .toLowerCase()
    .replace(/[ךםןףץ]/g, (c) => FINALS[c]!)
    .replace(/["'׳״`.,־–—\-_/\\()[\]*:;]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
const squash = (text: string) => norm(text).replace(/ /g, "");

export type Suggestion = { id: string; label: string; sub: string };

type Account = { key: string; name: string; city?: string };

/** הנרמול נעשה פעם אחת לכל רשימה (WeakMap על המערך עצמו, שנשאר אותו מערך עד שהרשימה נטענת מחדש) ולא לכל לקוח בכל הקלדה */
type Indexed<T> = { a: T; key: string; name: string; flat: string };
const customerIndex = new WeakMap<object, Indexed<Account>[]>();
function indexOfAccounts<T extends Account>(accounts: T[]): Indexed<T>[] {
  let ix = customerIndex.get(accounts) as Indexed<T>[] | undefined;
  if (!ix) {
    ix = accounts.map((a) => ({ a, key: a.key.trim().toLowerCase(), name: norm(a.name), flat: squash(a.name) }));
    customerIndex.set(accounts, ix);
  }
  return ix;
}

/** כל מילה שהוקלדה נמצאת בשם (בכל מקום בו), או שהמחרוזת היא חלק מהמפתח. הדירוג: מפתח זהה, מפתח שמתחיל, שם שמתחיל, שם שמכיל */
export function suggestCustomers<T extends Account>(accounts: T[], query: string, max = SUGGEST_MAX): T[] {
  const q = norm(query);
  if (!q) return [];
  const words = q.split(" ");
  const flat = q.replace(/ /g, "");
  const keyLike = /^[\w-]+$/.test(q);
  const hasDigit = /\d/.test(q);
  const ranked: { a: T; rank: number }[] = [];
  for (const x of indexOfAccounts(accounts)) {
    let rank = -1;
    if (x.key === q) rank = 0;
    else if (keyLike && x.key.startsWith(q)) rank = 1;
    else if (x.name.startsWith(q)) rank = 2;
    else if (words.every((w) => x.name.includes(w)) || x.flat.includes(flat)) rank = 3;
    else if (hasDigit && x.key.includes(q)) rank = 4;
    if (rank >= 0) ranked.push({ a: x.a, rank });
  }
  return ranked.sort((x, y) => x.rank - y.rank || x.a.name.localeCompare(y.a.name, "he")).slice(0, max).map((r) => r.a);
}

export const customerSuggestion = (a: Account): Suggestion => ({ id: a.key, label: a.name, sub: a.key });

/** pick: הטקסט לא נפתר ללקוח אחד (hash.cb.pick); no-list: הרשימה לא נטענה או ריקה, והטקסט אינו מפתח מספרי. ההודעות עצמן במסך, דרך t() */
export type CustomerResolution = { ok: true; key: string; name: string } | { ok: false; reason: "pick" | "no-list" };

/**
 * מה נשלח כמפתח הלקוח: ריק — כל הלקוחות. מפתח מדויק מהרשימה, או שם שזהה (בלי הבדל באותיות ובפיסוק) ללקוח אחד בדיוק — הלקוח.
 * כל דבר אחר (שם חלקי, כמה לקוחות, לא ידוע) — pick, ושום שאילתה. הרשימה לא נטענה / ריקה: מפתח מספרי עובר כמו שהוא, אחרת no-list.
 */
export function resolveCustomer(accounts: Account[] | null, text: string, selected?: string): CustomerResolution {
  const said = text.replace(BIDI, "").trim();
  if (!said) return { ok: true, key: "", name: "" };
  if (!accounts?.length) return /^\d+$/.test(said) ? { ok: true, key: said, name: "" } : { ok: false, reason: "no-list" };
  if (selected) {
    const picked = accounts.find((a) => a.key === selected);
    // הבחירה תקפה כל עוד הטקסט בשדה הוא עדיין מה שנבחר ("שם · מפתח" או שם או מפתח)
    // השם מנוקה מסימני כיוון כמו הטקסט שהוקלד: שם עם סימנים (הועתק מחשבשבת) נבחר גם הוא
    const pickedName = picked?.name.replace(BIDI, "");
    if (picked && (said === pickedName || said === picked.key || said === `${pickedName} · ${picked.key}`)) return { ok: true, key: picked.key, name: picked.name };
  }
  const ix = indexOfAccounts(accounts);
  const lower = said.toLowerCase();
  const byKey = ix.find((x) => x.key === lower);
  if (byKey) return { ok: true, key: byKey.a.key, name: byKey.a.name };
  const flat = squash(said);
  const exact = ix.filter((x) => x.flat === flat);
  if (exact.length === 1) return { ok: true, key: exact[0]!.a.key, name: exact[0]!.a.name };
  return { ok: false, reason: "pick" };
}

type Item = { itemKey: string; itemName: string; alterNum?: string };

type IndexedItem<T> = { it: T; key: string; keyFlat: string; name: string; flat: string; alterFlat: string };
const itemIndex = new WeakMap<object, IndexedItem<Item>[]>();
function indexOfItems<T extends Item>(items: T[]): IndexedItem<T>[] {
  let ix = itemIndex.get(items) as IndexedItem<T>[] | undefined;
  if (!ix) {
    ix = items.map((it) => ({ it, key: it.itemKey.trim().toLowerCase(), keyFlat: squash(it.itemKey), name: norm(it.itemName), flat: squash(it.itemName), alterFlat: squash(it.alterNum ?? "") }));
    itemIndex.set(items, ix);
  }
  return ix;
}

/** פריט לפי כל חלק מהשם (מכיל, לא רק תחילת מילה) או המק״ט / המבלט */
export function suggestItems<T extends Item>(items: T[], query: string, max = SUGGEST_MAX): T[] {
  const q = norm(query);
  if (!q) return [];
  const words = q.split(" ");
  const flat = q.replace(/ /g, "");
  const ranked: { it: T; rank: number }[] = [];
  for (const x of indexOfItems(items)) {
    let rank = -1;
    if (x.key === q || x.keyFlat === flat) rank = 0;
    else if (x.key.startsWith(q) || x.keyFlat.startsWith(flat)) rank = 1;
    else if (x.key.includes(q) || x.keyFlat.includes(flat) || (x.alterFlat && x.alterFlat.includes(flat))) rank = 2;
    else if (x.name.startsWith(q)) rank = 3;
    else if (words.every((w) => x.name.includes(w)) || x.flat.includes(flat)) rank = 4;
    if (rank >= 0) ranked.push({ it: x.it, rank });
  }
  return ranked.sort((x, y) => x.rank - y.rank || x.it.itemKey.localeCompare(y.it.itemKey, "he", { numeric: true })).slice(0, max).map((r) => r.it);
}

export const itemSuggestion = (it: Item): Suggestion => ({ id: it.itemKey, label: it.itemName || it.itemKey, sub: it.itemKey });

/** פריטים שמוצגים בכרטיס הלקוח כשמסננים: מכיל בשם, במק״ט או במבלט (בלי דירוג — הסדר של הרשימה נשמר) */
export function filterItems<T extends Item>(items: T[], query: string): T[] {
  const q = norm(query);
  if (!q) return items;
  const words = q.split(" ");
  const flat = q.replace(/ /g, "");
  return indexOfItems(items)
    .filter((x) => x.key.includes(q) || x.keyFlat.includes(flat) || x.alterFlat.includes(flat) || words.every((w) => x.name.includes(w)) || x.flat.includes(flat))
    .map((x) => x.it);
}

/**
 * טעינת רשימת הלקוחות במסך הדוח, כפונקציה נבדקת (ה־effect רק קורא לה, עם [userId, attempt]): בדיוק בקשה אחת לכל קריאה.
 * רשימה ריקה או שגיאה — onFail פעם אחת, ושום בקשה נוספת עד שמפעילים אותה שוב ("נסו שוב"). מחזירה ביטול (הרכיב נעלם / המשתמש התחלף).
 */
export function runListLoad<L extends { accounts: unknown[] }>(opts: { fresh: () => L | null; load: () => Promise<L | null>; onList: (list: L) => void; onFail: () => void }): () => void {
  let live = true;
  const cached = opts.fresh();
  if (cached?.accounts.length) opts.onList(cached);
  else
    opts
      .load()
      .then((list) => {
        if (!live) return;
        if (list?.accounts.length) opts.onList(list);
        else opts.onFail();
      })
      .catch(() => {
        if (live) opts.onFail();
      });
  return () => {
    live = false;
  };
}
