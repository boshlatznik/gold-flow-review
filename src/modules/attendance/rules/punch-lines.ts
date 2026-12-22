/**
 * The "החתמות" list of the hours page, one line per entry → exit pair (the owner 13.12.2026:
 * "את ההחתמות אני רוצה בשורה אחת כניסה ויציאה"). Pure, no imports, so node's own test runner reads it.
 *
 * The pairs come from the server's pairing (DayRowView.pairs: inId / outId), so the list says what the
 * day row says (a night shift, an exit without an entry, a double entry). A punch that is in no pair
 * (a voided one) gets a line of its own on its side. Lines run by worker, then by time.
 */

export type LinePunch = {
  id: string;
  userId: string;
  direction: "in" | "out";
  at: string;
  voided: boolean;
};
export type LinePair = { inId: string; outId: string; open: boolean };
export type PunchLine<P extends LinePunch> = {
  key: string;
  userId: string;
  in: P | null;
  out: P | null;
  open: boolean;
};

export function punchLines<P extends LinePunch>(
  rows: { userId: string; pairs: LinePair[] }[],
  punches: P[],
): PunchLine<P>[] {
  const byId = new Map(punches.map((p) => [p.id, p]));
  const used = new Set<string>();
  const lines: PunchLine<P>[] = [];
  for (const r of rows) {
    for (const pair of r.pairs) {
      const pin = (pair.inId && byId.get(pair.inId)) || null;
      const pout = (pair.outId && byId.get(pair.outId)) || null;
      if (!pin && !pout) continue;
      if (pin) used.add(pin.id);
      if (pout) used.add(pout.id);
      lines.push({
        key: `${pin?.id ?? ""}|${pout?.id ?? ""}`,
        userId: r.userId,
        in: pin,
        out: pout,
        open: pair.open && !pout,
      });
    }
  }
  for (const p of punches) {
    if (used.has(p.id)) continue;
    lines.push({
      key: p.id,
      userId: p.userId,
      in: p.direction === "in" ? p : null,
      out: p.direction === "out" ? p : null,
      open: false,
    });
  }
  const first = (l: PunchLine<P>) => (l.in ?? l.out)!.at;
  const order = new Map(rows.map((r, i) => [r.userId, i]));
  return lines.sort(
    (a, b) =>
      (order.get(a.userId) ?? 1e9) - (order.get(b.userId) ?? 1e9) ||
      a.userId.localeCompare(b.userId) ||
      Date.parse(first(a)) - Date.parse(first(b)),
  );
}

/**
 * The fix popup of one entry → exit pair on the hours page (the owner 16.12.2026: "תיקון יהיה בלחיצה על ההחתמה הספציפית של העובד באותו היום,
 * יקפיץ חלונית לתיקון"; the office worker wanted half an hour more and added an ENTRY at 16:45 instead). Each side of the pair is either a punch to fix
 * (time / direction / mark deleted) or a missing one to add, preset to that side's direction at the other side's time.
 */
export type PairSide = { direction: "in" | "out"; fix: string } | { direction: "in" | "out"; add: string };
export function pairSides(pair: { inId: string; outId: string; in: string; out: string }, date: string): [PairSide, PairSide] {
  const fallback = `${date}T09:00:00+02:00`;
  return [
    pair.inId ? { direction: "in", fix: pair.inId } : { direction: "in", add: pair.out || fallback },
    pair.outId ? { direction: "out", fix: pair.outId } : { direction: "out", add: pair.in || fallback },
  ];
}

/**
 * The time fields of a fix (the owner 16.12.2026: "בישראל קוראים תאריך קודם יום ואחכ חודש DD/MM/YYYY"): the browser's datetime field showed
 * 12/16/2026, 10:45 AM. A date is typed and shown DD/MM/YYYY (also with . or -), a time 24-hour HH:MM.
 */
export function ilDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
}

/** "16/12/2026" → "2026-12-16"; "" when it is not a real date */
export function parseIlDate(v: string): string {
  const m = /^\s*(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})\s*$/.exec(v);
  if (!m) return "";
  const [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return "";
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** "16:45" / "7:05" → minutes of the day; null when it is not a 24-hour time */
export function parseHm(v: string): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(v);
  if (!m) return null;
  const [h, mi] = [Number(m[1]), Number(m[2])];
  return h <= 23 && mi <= 59 ? h * 60 + mi : null;
}
