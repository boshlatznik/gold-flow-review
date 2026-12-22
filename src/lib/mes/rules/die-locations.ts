/**
 * קובץ מיקומי המבלטים (Excel של בדיקה פיזית) → החלטה לכל מבלט. בלי מסד.
 *
 * מבנה הקובץ (כמו "מיקומי מבלטים 2026"):
 * • "רשימת מבלטים": קבוצות של 3 עמודות — מספר מבלט, איתור (אות המדף), ריק. בשורה 3 כותרת האזור (אולם הדבקה, ליד מיכאל…),
 *   בשורה 1 "נבדק פיזית…" ובשורה 2 תאריך הבדיקה. הקבוצה הראשונה = "מבלטים שהושמדו"; קבוצה שכתוב בה "לא נמצאו" = לא נמצאו בבדיקה.
 *   מימין: "חדרון צבעי דפוס" לפי לקוחות (שם הלקוח בשורה 4, המספרים מתחתיו).
 * • "טבלה מפורטת": מס מבלט, מיקום (אזור), איתור, לקוח, תיאור, שימוש אחרון.
 * • "מבלטים להשמדה": תאריך, איתור, מבלט — בשני צדדים.
 * מספר שמסתיים או מתחיל ב־P = מערכת הפירוק של אותו מבלט (134088P → פירוק של 134088). "/" = שני מבלטים באותו מקום.
 * מבלט שרשום ביותר ממקום אחד: נכתב המקום שנבדק אחרון, ונפתחת שאלה עם כל המקומות.
 */
import { dotKey } from "./dies";
import { fmtDate } from "./dates";

type Rows = { r: number; c: string[] }[];

export type LocPlace = { place: string; locator: string; checked: string; source: string };
export type DieLocationPlan = {
  key: string;
  dot: string;
  /** המקום שנבדק אחרון (או "" אם אין מקום חי) */
  location: string;
  checked: string;
  /** כמה מקומות שונים — שאלה פתוחה עד שעונים */
  dieQuestion: LocPlace[];
  hasStrip: boolean;
  stripLocation: string;
  stripQuestion: LocPlace[];
  /** הושמד / ברשימת השמדה, כשאין לו מקום חי במדפים */
  scrap: string;
  notes: string[];
};

const clean = (v: unknown) => String(v ?? "").trim();
const norm = (s: string) => s.replace(/\s+/g, " ").replace(/^ליד ה(?=\S)/, "ליד ").trim();

/** "23.5.24" → 2024-05-23 · "1.25" → 2025-01-01 · "12.07.26" → 2026-07-12. לא תאריך → "" */
export function checkDate(raw: string): string {
  const m = /^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?$/.exec(clean(raw));
  if (!m) return "";
  const [d, mo, y] = m[3] ? [Number(m[1]), Number(m[2]), Number(m[3])] : [1, Number(m[1]), Number(m[2])];
  const year = y < 100 ? 2000 + y : y;
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return "";
  return `${year}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** מספר מהקובץ → מבלטים: [{ base, strip }] ("154556/161809" → שניים; "134088P" → פירוק של 134088) */
export function parseDieNo(raw: string): { base: string; strip: boolean }[] {
  return clean(raw)
    .split("/")
    .map((part) => part.toUpperCase().replace(/[\s[\]?]/g, ""))
    .filter((part) => /\d/.test(part))
    .map((part) => {
      const strip = /^P(?=\d)/.test(part) || /\dP$/.test(part);
      const base = part.replace(/^P(?=\d)/, "").replace(/(?<=\d)P$/, "");
      return { base, strip };
    });
}

type Entry = { base: string; strip: boolean; place: string; locator: string; checked: string; source: string; kind: "live" | "destroyed" | "notFound" | "toDestroy" };

export function planDieLocations(book: Record<string, Rows>): { plans: DieLocationPlan[]; entries: number; skipped: string[] } {
  const entries: Entry[] = [];
  const skipped = new Set<string>();
  const push = (raw: string, e: Omit<Entry, "base" | "strip">) => {
    const parts = parseDieNo(raw);
    if (!parts.length) {
      if (clean(raw)) skipped.add(clean(raw));
      return;
    }
    for (const p of parts) entries.push({ ...e, ...p });
  };

  const grid = book["רשימת מבלטים"] ?? [];
  const row = (n: number) => grid.find((x) => x.r === n)?.c ?? [];
  const head = row(3);
  const checks = row(1);
  const dates = row(2);
  const customers = row(4);
  for (let col = 0; col < head.length; col++) {
    const first = col === 0;
    if (!first && head[col] !== "מס מבלט") continue;
    const area = first ? "" : norm(clean(head[col + 1]));
    const date = checkDate(dates[col] || dates[col + 1] || "");
    const notFound = /לא נמצאו/.test(checks[col] || checks[col + 1] || "");
    for (const x of grid.filter((x) => x.r >= 4)) {
      const raw = clean(x.c[col]);
      if (!raw) continue;
      const locator = clean(x.c[col + 1]);
      push(raw, {
        place: first ? "" : [locator, area].filter(Boolean).join(" · "),
        locator,
        checked: date,
        source: first ? "מבלטים שהושמדו" : `רשימת מבלטים · ${area}${date ? ` · נבדק ${fmtDate(date)}` : ""}`,
        kind: first ? "destroyed" : notFound ? "notFound" : "live",
      });
    }
  }
  // חדרון צבעי דפוס: לפי לקוחות (עמודה שבשורה 4 שלה שם לקוח, מימין לעמודת "חדרון צבעי דפוס")
  const roomCol = head.findIndex((h) => /חדרון/.test(h ?? ""));
  if (roomCol >= 0) {
    for (let col = roomCol; col < Math.max(customers.length, roomCol + 6); col++) {
      const customer = clean(customers[col]);
      if (!customer || /\d/.test(customer)) continue;
      for (const x of grid.filter((x) => x.r >= 5)) {
        const raw = clean(x.c[col]);
        if (raw) push(raw, { place: `${customer} · חדרון צבעי דפוס`, locator: customer, checked: "", source: "חדרון צבעי דפוס", kind: "live" });
      }
    }
  }
  // טבלה מפורטת
  for (const x of (book["טבלה מפורטת"] ?? []).filter((x) => x.r >= 2)) {
    const raw = clean(x.c[5]);
    if (!raw) continue;
    const area = norm(clean(x.c[3]));
    const locator = clean(x.c[4]);
    push(raw, { place: [locator, area].filter(Boolean).join(" · "), locator, checked: "", source: "טבלה מפורטת", kind: "live" });
  }
  // מבלטים להשמדה (שני צדדים: תאריך, איתור, מבלט)
  for (const x of (book["מבלטים להשמדה"] ?? []).filter((x) => x.r >= 4)) {
    for (const [d, l, n] of [
      [2, 3, 4],
      [7, 8, 9],
    ] as const) {
      const raw = clean(x.c[n]);
      if (raw) push(raw, { place: "", locator: clean(x.c[l]), checked: checkDate(clean(x.c[d])), source: "מבלטים להשמדה", kind: "toDestroy" });
    }
  }

  const byKey = new Map<string, Entry[]>();
  for (const e of entries) {
    const key = dotKey(e.base);
    if (!key) continue;
    (byKey.get(key) ?? byKey.set(key, []).get(key)!).push(e);
  }
  // המקום שנבדק אחרון; שאלה כשיש יותר מאיתור אחד
  const decide = (list: Entry[], gone = false): { place: string; checked: string; question: LocPlace[] } => {
    // מבלט שהושמד: לא נותנים לו מקום מהטבלה המפורטת
    const live = list.filter((e) => e.kind === "live" && e.place && !(gone && e.source === "טבלה מפורטת"));
    if (!live.length) return { place: "", checked: "", question: [] };
    const ranked = [...live].sort((a, b) => (a.checked === b.checked ? (a.source.startsWith("רשימת") ? -1 : 1) : a.checked > b.checked ? -1 : 1));
    const byLocator = new Map<string, LocPlace>();
    for (const e of ranked) {
      const id = (e.locator || e.place).toUpperCase();
      if (!byLocator.has(id)) byLocator.set(id, { place: e.place, locator: e.locator, checked: e.checked, source: e.source });
    }
    return { place: ranked[0]!.place, checked: ranked[0]!.checked, question: byLocator.size > 1 ? [...byLocator.values()] : [] };
  };
  const plans: DieLocationPlan[] = [];
  for (const [key, list] of byKey) {
    const dies = list.filter((e) => !e.strip);
    const strips = list.filter((e) => e.strip);
    const notes: string[] = [];
    // מה שמונע השמדה: מדף שנבדק בפועל (הרשימה או החדרון) — לא הטבלה המפורטת, שאין בה תאריך בדיקה
    const hasLive = dies.some((e) => e.kind === "live" && e.source !== "טבלה מפורטת");
    let scrap = "";
    const destroyed = dies.find((e) => e.kind === "destroyed");
    const toDestroy = dies.find((e) => e.kind === "toDestroy");
    const notFound = dies.find((e) => e.kind === "notFound");
    if (destroyed) {
      if (hasLive) notes.push("רשום גם ב'מבלטים שהושמדו'");
      else scrap = `הושמד (קובץ מיקומים${destroyed.locator ? ` · ${destroyed.locator}` : ""})`;
    }
    if (toDestroy && !scrap) {
      if (hasLive) notes.push(`ברשימת השמדה${toDestroy.checked ? ` ${fmtDate(toDestroy.checked)}` : ""}`);
      else scrap = `ברשימת השמדה${toDestroy.checked ? ` ${fmtDate(toDestroy.checked)}` : ""}`;
    }
    const die = decide(dies, Boolean(scrap));
    const strip = decide(strips, Boolean(scrap));
    if (notFound && !hasLive) notes.push(`לא נמצא בבדיקה פיזית${notFound.checked ? ` ${fmtDate(notFound.checked)}` : ""}`);
    plans.push({
      key,
      dot: (dies[0] ?? strips[0])!.base,
      location: die.place,
      checked: die.checked,
      dieQuestion: die.question,
      hasStrip: strips.length > 0,
      stripLocation: strip.place,
      stripQuestion: strip.question,
      scrap,
      notes,
    });
  }
  return { plans, entries: entries.length, skipped: [...skipped] };
}
