/**
 * כמה נתונים כל פעולת שרת מחזירה (מפרט 06, רגרסיית Neon egress, 23.11.2026): שורות וגודל תשובה משוער לכל פעולה, כדי לדעת
 * מי "מורידה" את התעבורה מהמסד — Neon מחייב על public network transfer, ושאילתה של 12 אלף שורות בכל פתיחת מסך עולה בכסף.
 *
 * • approxRows: כמה שורות בתשובה — אורך הרשימות (בעומק 2), מצטבר. תשובה שהיא לא רשימה / אובייקט עם רשימות — 0.
 * • approxBytes: אורך ה־JSON של התשובה (UTF-16 → בתים לפי אורך המחרוזת; מספיק לדירוג). נמדד רק על דגימה (כל N־ית לכל פעולה),
 *   כדי לא לשלם סידור כפול בכל קריאה, ותשובה ענקית נחתכת בספירה (cap) — חשוב לדעת שהיא גדולה, לא כמה בדיוק.
 * • createByteTally: סיכום בזיכרון של המופע — קריאות, שורות, בתים, מקסימום — ושורה אחת ביומן (JSON) כל חלון (5 דקות). ‏
 *   scripts/fn-bytes-top.mjs מקבץ את השורות מיומן Vercel ל־5 הפעולות הגדולות ביום עבודה.
 * טהור: בלי SDK ובלי מסד (נבדק ב־_test/db/fn-bytes.test.ts). לא משנה תשובה ולא זורק.
 */

export const BYTES_CAP = 8_000_000;
export const SAMPLE_EVERY = 3;
export const FLUSH_MS = 5 * 60_000;

export function approxRows(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") {
    let n = 0;
    for (const v of Object.values(value as Record<string, unknown>)) if (Array.isArray(v)) n += v.length;
    return n;
  }
  return 0;
}

/** אורך ה־JSON; null כשאי אפשר לסדר (מעגל, BigInt) — לא נספר, לא נופל */
export function approxBytes(value: unknown, cap = BYTES_CAP): number | null {
  try {
    const s = JSON.stringify(value);
    if (s === undefined) return 0;
    return Math.min(s.length, cap);
  } catch {
    return null;
  }
}

export type TallyRow = { fn: string; calls: number; sampled: number; rows: number; bytes: number; maxBytes: number };

export function createByteTally(opts: { every?: number; windowMs?: number; clock?: () => number } = {}) {
  const every = Math.max(1, opts.every ?? SAMPLE_EVERY);
  const windowMs = opts.windowMs ?? FLUSH_MS;
  const clock = opts.clock ?? Date.now;
  const rows = new Map<string, TallyRow>();
  let since = clock();
  const seen = new Map<string, number>();
  return {
    /** האם לדגום את הקריאה הזו (כל every־ית לפעולה; הראשונה תמיד) */
    shouldSample(fn: string): boolean {
      const n = (seen.get(fn) ?? 0) + 1;
      seen.set(fn, n);
      if (seen.size > 600) seen.delete(seen.keys().next().value as string);
      return n === 1 || n % every === 0;
    },
    /** מוסיף קריאה (sampled: נמדדה). מחזיר שורת יומן כשהחלון נגמר, אחרת null */
    record(fn: string, sample: { rows: number; bytes: number } | null): string | null {
      const row = rows.get(fn) ?? { fn, calls: 0, sampled: 0, rows: 0, bytes: 0, maxBytes: 0 };
      row.calls++;
      if (sample) {
        row.sampled++;
        row.rows += sample.rows;
        row.bytes += sample.bytes;
        row.maxBytes = Math.max(row.maxBytes, sample.bytes);
      }
      rows.set(fn, row);
      if (clock() - since < windowMs) return null;
      return this.flush();
    },
    flush(): string | null {
      const top = [...rows.values()].filter((r) => r.sampled > 0).sort((a, b) => b.bytes / b.sampled * b.calls - a.bytes / a.sampled * a.calls).slice(0, 15);
      rows.clear();
      since = clock();
      return top.length ? JSON.stringify({ t: "fn-bytes", every, fns: top }) : null;
    },
  };
}

/** סיכום שורות יומן של fn-bytes (מיומן Vercel) ל־N הפעולות הגדולות: בתים מוערכים = ממוצע לדגימה × קריאות */
export function topFromLogs(lines: string[], n = 5): { fn: string; calls: number; rowsPerCall: number; bytesPerCall: number; estBytes: number }[] {
  const acc = new Map<string, TallyRow>();
  for (const line of lines) {
    const at = line.indexOf('{"t":"fn-bytes"');
    if (at < 0) continue;
    try {
      const o = JSON.parse(line.slice(at)) as { fns?: TallyRow[] };
      for (const r of o.fns ?? []) {
        const cur = acc.get(r.fn) ?? { fn: r.fn, calls: 0, sampled: 0, rows: 0, bytes: 0, maxBytes: 0 };
        cur.calls += r.calls;
        cur.sampled += r.sampled;
        cur.rows += r.rows;
        cur.bytes += r.bytes;
        cur.maxBytes = Math.max(cur.maxBytes, r.maxBytes);
        acc.set(r.fn, cur);
      }
    } catch {
      // שורה פגומה (נחתכה ביומן)
    }
  }
  return [...acc.values()]
    .filter((r) => r.sampled > 0)
    .map((r) => ({ fn: r.fn, calls: r.calls, rowsPerCall: Math.round(r.rows / r.sampled), bytesPerCall: Math.round(r.bytes / r.sampled), estBytes: Math.round((r.bytes / r.sampled) * r.calls) }))
    .sort((a, b) => b.estBytes - a.estBytes)
    .slice(0, n);
}
