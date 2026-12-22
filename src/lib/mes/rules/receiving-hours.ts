/**
 * שעות קבלה (בעלים 4.11: "עדיף לבחור בשעון"). הטקסט ב־customer_ship_locations.hours נשאר המקור: הוא מה שמודפס בתעודה,
 * והשעון רק קורא וכותב אותו. טקסט ישן שברור נקרא כמו שהוא, ומה שלא נקרא לא מנוחש ומסומן למשרד.
 * ימים: 0 = ראשון ... 6 = שבת. בלי ימים = כל יום. דקות מתחילת היום.
 */
export type HoursWindow = { days: number[]; from: number; to: number };
export type HoursRead = { ok: true; windows: HoursWindow[] } | { ok: false };

export const DAY_LETTERS = ["א", "ב", "ג", "ד", "ה", "ו", "ש"] as const;
const DAY_WORDS: Record<string, number> = { ראשון: 0, שני: 1, שלישי: 2, רביעי: 3, חמישי: 4, שישי: 5, שבת: 6, א: 0, ב: 1, ג: 2, ד: 3, ה: 4, ו: 5, ש: 6 };
const DAY = "ראשון|שלישי|רביעי|חמישי|שישי|שבת|שני|א|ב|ג|ד|ה|ו|ש";
const NOT_LETTER = "(?![\\u05D0-\\u05EA])";
const SKIP = /^[\s,;]+/;
const TIMES = /^(\d{1,2})(?::(\d{2}))?\s*-\s*(\d{1,2})(?::(\d{2}))?(?![\d:])/;
const DAY_RANGE = new RegExp(`^(${DAY})\\s*-\\s*(${DAY})${NOT_LETTER}`);
const ONE_DAY = new RegExp(`^(${DAY})${NOT_LETTER}`);

function clean(text: string): string {
  return text
    .replace(/[׳'`´"״]/g, "")
    .replace(/[–—־]/g, "-")
    .replace(/(^|\s)(ימים|יום|שעות קבלה|שעות|משעה|בין)(?=\s|$)/g, " ")
    .replace(/(^|\s)מ(?=\d)/g, "$1")
    .replace(/\s+(?:עד|ל)\s*(?=\d)/g, "-")
    .trim();
}

const minutes = (h: string, m: string | undefined): number | null => {
  const hour = Number(h);
  const minute = m === undefined ? 0 : Number(m);
  return hour > 24 || minute > 59 || (hour === 24 && minute > 0) ? null : hour * 60 + minute;
};

export function readHours(text: string): HoursRead {
  let rest = clean(text);
  const windows: HoursWindow[] = [];
  let pending: number[] = [];
  let lastDays: number[] = [];
  while (rest) {
    const skip = SKIP.exec(rest);
    if (skip) {
      rest = rest.slice(skip[0].length);
      continue;
    }
    const t = TIMES.exec(rest);
    if (t) {
      const from = minutes(t[1]!, t[2]);
      const to = minutes(t[3]!, t[4]);
      if (from === null || to === null || from >= to) return { ok: false };
      const days = pending.length > 0 ? pending : lastDays;
      windows.push({ days: [...days], from, to });
      lastDays = days;
      pending = [];
      rest = rest.slice(t[0].length);
      continue;
    }
    const range = DAY_RANGE.exec(rest);
    if (range) {
      const a = DAY_WORDS[range[1]!]!;
      const b = DAY_WORDS[range[2]!]!;
      if (b <= a) return { ok: false };
      for (let d = a; d <= b; d++) if (!pending.includes(d)) pending.push(d);
      rest = rest.slice(range[0].length);
      continue;
    }
    const one = ONE_DAY.exec(rest);
    if (one) {
      const d = DAY_WORDS[one[1]!]!;
      if (!pending.includes(d)) pending.push(d);
      rest = rest.slice(one[0].length);
      continue;
    }
    return { ok: false };
  }
  if (pending.length > 0) return { ok: false };
  return { ok: true, windows };
}

const letter = (d: number) => `${DAY_LETTERS[d]}׳`;

function daysText(days: number[]): string {
  const sorted = [...days].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; ) {
    let end = i;
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end]! + 1) end++;
    parts.push(end > i ? `${letter(sorted[i]!)}–${letter(sorted[end]!)}` : letter(sorted[i]!));
    i = end + 1;
  }
  return parts.join(",");
}

export const clockText = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`;
/** הערך של שדה שעה בדפדפן: "07:30" */
export const clockInput = (m: number) => clockText(Math.min(m, 23 * 60 + 59)).padStart(5, "0");
export const fromClockInput = (v: string) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));

/** מה שנשמר ומודפס: "א׳–ה׳ 7:00–14:00, ו׳ 7:00–12:00". חלון באותם ימים כמו הקודם נכתב בלי לחזור על הימים */
export function formatHours(windows: HoursWindow[]): string {
  let last = "";
  return windows
    .map((w, i) => {
      const days = daysText(w.days);
      const time = `${clockText(w.from)}–${clockText(w.to)}`;
      const same = i > 0 && days === last;
      last = days;
      return days && !same ? `${days} ${time}` : time;
    })
    .join(", ");
}

/** השעות ביום מסוים. [] = סגור באותו יום; null = אין שעות או שלא נקראו, ולכן אי אפשר להסתמך עליהן */
export function windowsOn(text: string, weekday: number): { from: number; to: number }[] | null {
  const read = readHours(text);
  if (!read.ok || read.windows.length === 0) return null;
  return read.windows.filter((w) => w.days.length === 0 || w.days.includes(weekday)).map((w) => ({ from: w.from, to: w.to }));
}
